use std::collections::HashMap;
use std::sync::Mutex;

use crate::capability::hmac_sha256;

// UNIT_BOUNDARY_DESCRIPTION: the link ticket: the api-server's answer that one machine may open one link into another, in a form the runner can check without asking anyone. The api-server gives one only after its access decision allows the dialing Agent on the target, and signs it with the ticket key the controller derives from this runner's token (capability::ticket_key). A ticket is the text `linkticket1.<dialer>.<target>.<key>.<nonce>.<expires>.<mac>`: two machine ids, the id of the API key the api-server decided with, 32 hex digits no ticket shares, the Unix second it expires at, and an HMAC-SHA256 under the ticket key over everything before the last dot. The runner checks nothing by the key's id: it keeps it with the open link, so the api-server can decide the link again with the same key. The fields cannot hold a dot, so one text reads one way only. `check` is the single place a ticket is judged, and every rule below must hold, so a ticket opens one link, from the machine it names, into the machine it names, once, for a short time. Held to contract/link-ticket.json on both sides.

const PREFIX: &str = "linkticket1";
const NONCE_HEX: usize = 32;
const MAC_HEX: usize = 64;

// UNIT_BOUNDARY_DESCRIPTION: the longest a ticket may still have to live when it is shown. The api-server signs tickets that live half a minute; one that claims more was not signed for this runner's clock, and refusing it also bounds how long a spent nonce must be remembered.
pub const MAX_LIFETIME_SECS: u64 = 120;

// UNIT_BOUNDARY_DESCRIPTION: the longest text read as a ticket: three ids of 63 characters, the fixed fields and their dots fit with room to spare, and nothing longer is ever parsed.
pub const TEXT_LIMIT: usize = 384;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ticket {
    pub dialer: String,
    pub target: String,
    pub key: String,
    pub nonce: String,
    pub expires: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Malformed,
    BadSignature,
    WrongDialer,
    Expired,
    TooLongLived,
    AlreadyUsed,
}

impl Refusal {
    pub fn reason(self) -> &'static str {
        match self {
            Refusal::Malformed => "the link ticket is not a ticket",
            Refusal::BadSignature => "the link ticket was not signed for this runner",
            Refusal::WrongDialer => "the link ticket was given to another machine",
            Refusal::Expired => "the link ticket has expired",
            Refusal::TooLongLived => "the link ticket expires too far ahead",
            Refusal::AlreadyUsed => "the link ticket was already used",
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a ticket's text as the api-server writes it, for the tests here and in crate::link, which stand in for the api-server. The runner itself never signs a ticket.
#[cfg(test)]
fn signed_part(ticket: &Ticket) -> String {
    format!(
        "{PREFIX}.{}.{}.{}.{}.{}",
        ticket.dialer, ticket.target, ticket.key, ticket.nonce, ticket.expires
    )
}

#[cfg(test)]
pub fn mint(key: &[u8; 32], ticket: &Ticket) -> String {
    let signed = signed_part(ticket);
    let mac = hex::encode(hmac_sha256(key, signed.as_bytes()));
    format!("{signed}.{mac}")
}

fn is_lower_hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// UNIT_BOUNDARY_DESCRIPTION: a ticket's fields as its text states them, before anything is believed. Every field has one spelling (ids as the runner names machines, which the id of a key fits too, lower-case hex of a fixed length, a decimal second with no leading zero), so two texts never read as one ticket.
fn parse(text: &str) -> Option<(Ticket, &str, &str)> {
    if text.len() > TEXT_LIMIT {
        return None;
    }
    let (signed, mac) = text.rsplit_once('.')?;
    let mut fields = signed.split('.');
    let (prefix, dialer, target, key, nonce, expires) = (
        fields.next()?,
        fields.next()?,
        fields.next()?,
        fields.next()?,
        fields.next()?,
        fields.next()?,
    );
    if fields.next().is_some() || prefix != PREFIX {
        return None;
    }
    let ids = [dialer, target, key]
        .iter()
        .all(|id| crate::state::is_machine_id(id));
    let digits = !expires.is_empty()
        && expires.len() <= 12
        && !expires.starts_with('0')
        && expires.bytes().all(|b| b.is_ascii_digit());
    if !ids || !digits || !is_lower_hex(nonce, NONCE_HEX) || !is_lower_hex(mac, MAC_HEX) {
        return None;
    }
    let ticket = Ticket {
        dialer: dialer.into(),
        target: target.into(),
        key: key.into(),
        nonce: nonce.into(),
        expires: expires.parse().ok()?,
    };
    Some((ticket, signed, mac))
}

// UNIT_BOUNDARY_DESCRIPTION: what the runner remembers between tickets: the latest second any ticket was checked at, and the nonces of the tickets used and not yet expired. The time rules and the once-only rule are decided together under one lock, against a clock that never goes back inside it: a check takes the later of the second its caller read and the latest second seen. A nonce is forgotten only once that clock has passed its ticket's expiry, and from then on that same clock refuses the ticket as expired, so a forgotten nonce never opens a link again, whatever order two connections arrive in and wherever the host's clock is set. A host clock that jumps ahead and comes back leaves tickets refused as expired until it catches up. This lives with the runner process: a runner that restarts forgets it, and a ticket used just before could open one more link in the seconds it has left, from the same machine into the same machine and nowhere else.
#[derive(Default)]
pub struct Spent {
    seen: Mutex<Seen>,
}

#[derive(Default)]
struct Seen {
    latest: u64,
    until: HashMap<String, u64>,
}

impl Spent {
    fn admit(&self, ticket: &Ticket, clock: u64) -> Result<(), Refusal> {
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        seen.latest = seen.latest.max(clock);
        let now = seen.latest;
        if ticket.expires <= now {
            return Err(Refusal::Expired);
        }
        if ticket.expires - now > MAX_LIFETIME_SECS {
            return Err(Refusal::TooLongLived);
        }
        seen.until.retain(|_, expires| *expires > now);
        if seen.until.contains_key(&ticket.nonce) {
            return Err(Refusal::AlreadyUsed);
        }
        seen.until.insert(ticket.nonce.clone(), ticket.expires);
        Ok(())
    }

    #[cfg(test)]
    fn remembered(&self) -> usize {
        self.seen.lock().unwrap().until.len()
    }
}

// UNIT_BOUNDARY_DESCRIPTION: whether a ticket opens a link for the machine that showed it, now. The rules, in the order they are checked: the text is a ticket; its signature is this runner's ticket key's, compared in the same time however much of it matches; it names the machine whose own dial socket it arrived on, which the caller knows from the socket and never from the guest; it has not expired; it does not claim to live longer than a ticket may; and it was never used before. The last three are one step under one lock (Spent), so of two connections showing one ticket at the same moment exactly one opens, and a ticket that has expired stays expired. A ticket is spent even when its link then fails to reach the target: the dialer asks for another.
pub fn check(
    key: &[u8; 32],
    spent: &Spent,
    text: &str,
    dialer: &str,
    clock: u64,
) -> Result<Ticket, Refusal> {
    let (ticket, signed, mac) = parse(text).ok_or(Refusal::Malformed)?;
    let expected = hex::encode(hmac_sha256(key, signed.as_bytes()));
    if !crate::http::constant_time_eq(mac.as_bytes(), expected.as_bytes()) {
        return Err(Refusal::BadSignature);
    }
    if ticket.dialer != dialer {
        return Err(Refusal::WrongDialer);
    }
    spent.admit(&ticket, clock)?;
    Ok(ticket)
}

#[cfg(test)]
mod tests {
    use super::*;

    // TEST_OVERVIEW: a ticket is the only thing that opens a link, so every way a ticket can be wrong is refused here by name: each test changes one thing about a good ticket and expects the one refusal that names it.

    const PARENT: &str = "agent-0123456789abcdef";
    const CHILD: &str = "agent-c000000000000001";
    const OTHER: &str = "agent-fedcba9876543210";
    const KEY_ID: &str = "0b9d4f7e-52c1-4f0a-9d63-1f2e3a4b5c6d";
    const NOW: u64 = 1_800_000_000;

    fn key() -> [u8; 32] {
        crate::capability::ticket_key(b"token")
    }

    fn ticket() -> Ticket {
        Ticket {
            dialer: PARENT.into(),
            target: CHILD.into(),
            key: KEY_ID.into(),
            nonce: "000102030405060708090a0b0c0d0e0f".into(),
            expires: NOW + 30,
        }
    }

    fn fresh(text: &str, dialer: &str, now: u64) -> Result<Ticket, Refusal> {
        check(&key(), &Spent::default(), text, dialer, now)
    }

    // TEST_SCENARIO: a ticket is signed in TypeScript and checked in Rust, held together only by the shared document: the runner derives the same text from the same key and fields, and admits it for the machine it names.
    #[test]
    fn a_ticket_is_what_the_contract_says() {
        let path = format!("{}/contract/link-ticket.json", env!("CARGO_MANIFEST_DIR"));
        let fixture: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let key = crate::capability::ticket_key(fixture["token"].as_str().unwrap().as_bytes());
        let stated = &fixture["ticket"];
        let ticket = Ticket {
            dialer: stated["dialer"].as_str().unwrap().into(),
            target: stated["target"].as_str().unwrap().into(),
            key: stated["key"].as_str().unwrap().into(),
            nonce: stated["nonce"].as_str().unwrap().into(),
            expires: stated["expires"].as_u64().unwrap(),
        };
        let text = stated["text"].as_str().unwrap();
        assert_eq!(mint(&key, &ticket), text);
        assert_eq!(
            check(
                &key,
                &Spent::default(),
                text,
                &ticket.dialer,
                ticket.expires - 1
            ),
            Ok(ticket)
        );
    }

    // TEST_SCENARIO: a good ticket, shown by the machine it names before it expires, is admitted and tells the runner the target.
    #[test]
    fn a_good_ticket_is_admitted() {
        let text = mint(&key(), &ticket());
        assert_eq!(fresh(&text, PARENT, NOW), Ok(ticket()));
        assert_eq!(fresh(&text, PARENT, NOW + 29), Ok(ticket()));
    }

    // TEST_SCENARIO: a ticket opens one link: the second showing is refused, also from the same machine, and a different ticket for the same pair still opens.
    #[test]
    fn a_ticket_is_used_once() {
        let spent = Spent::default();
        let text = mint(&key(), &ticket());
        assert_eq!(check(&key(), &spent, &text, PARENT, NOW), Ok(ticket()));
        assert_eq!(
            check(&key(), &spent, &text, PARENT, NOW + 1),
            Err(Refusal::AlreadyUsed)
        );
        let next = Ticket {
            nonce: "ff0102030405060708090a0b0c0d0e0f".into(),
            ..ticket()
        };
        assert_eq!(
            check(&key(), &spent, &mint(&key(), &next), PARENT, NOW + 1),
            Ok(next)
        );
    }

    // TEST_SCENARIO: of many connections showing one ticket at the same moment, exactly one is admitted.
    #[test]
    fn one_of_many_at_once_is_admitted() {
        let spent = std::sync::Arc::new(Spent::default());
        let text = mint(&key(), &ticket());
        let admitted: usize = (0..16)
            .map(|_| {
                let (spent, text) = (spent.clone(), text.clone());
                std::thread::spawn(move || check(&key(), &spent, &text, PARENT, NOW).is_ok())
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|t| usize::from(t.join().unwrap()))
            .sum();
        assert_eq!(admitted, 1);
    }

    // TEST_SCENARIO: a ticket is good only for the machine it names as the dialer: shown on another machine's socket, the target's own included, it is refused, and it is not spent by that, so its owner can still use it.
    #[test]
    fn a_ticket_shown_by_another_machine_is_refused() {
        let spent = Spent::default();
        let text = mint(&key(), &ticket());
        for thief in [OTHER, CHILD] {
            assert_eq!(
                check(&key(), &spent, &text, thief, NOW),
                Err(Refusal::WrongDialer)
            );
        }
        assert_eq!(check(&key(), &spent, &text, PARENT, NOW), Ok(ticket()));
    }

    // TEST_SCENARIO: a ticket is refused from the second it expires at, and one that claims to live longer than a ticket may is refused however it was signed.
    #[test]
    fn a_ticket_outside_its_time_is_refused() {
        let text = mint(&key(), &ticket());
        assert_eq!(fresh(&text, PARENT, NOW + 30), Err(Refusal::Expired));
        assert_eq!(fresh(&text, PARENT, NOW + 3600), Err(Refusal::Expired));
        let far = Ticket {
            expires: NOW + MAX_LIFETIME_SECS + 1,
            ..ticket()
        };
        assert_eq!(
            fresh(&mint(&key(), &far), PARENT, NOW),
            Err(Refusal::TooLongLived)
        );
        let edge = Ticket {
            expires: NOW + MAX_LIFETIME_SECS,
            ..ticket()
        };
        assert_eq!(fresh(&mint(&key(), &edge), PARENT, NOW), Ok(edge));
    }

    // TEST_SCENARIO: a signature made under another runner's key, under the runner's token itself, under the usage capability's key or under an empty key is refused, and so is a good signature moved onto any changed field: the target, the dialer, the key, the nonce or the expiry.
    #[test]
    fn a_ticket_not_signed_by_this_runners_ticket_key_is_refused() {
        let good = ticket();
        let other_runner = crate::capability::ticket_key(b"another token");
        let mut token_as_key = [0u8; 32];
        token_as_key[..5].copy_from_slice(b"token");
        let usage_key = hmac_sha256(b"token", b"vm-runner usage capability key v1");
        for wrong in [other_runner, token_as_key, usage_key, [0u8; 32]] {
            assert_eq!(
                fresh(&mint(&wrong, &good), PARENT, NOW),
                Err(Refusal::BadSignature)
            );
        }
        let text = mint(&key(), &good);
        let mac = text.rsplit_once('.').unwrap().1;
        let moved = [
            Ticket {
                target: OTHER.into(),
                ..good.clone()
            },
            Ticket {
                dialer: OTHER.into(),
                ..good.clone()
            },
            Ticket {
                key: "another-key".into(),
                ..good.clone()
            },
            Ticket {
                nonce: "ff0102030405060708090a0b0c0d0e0f".into(),
                ..good.clone()
            },
            Ticket {
                expires: good.expires + 60,
                ..good.clone()
            },
        ];
        for changed in moved {
            let forged = format!("{}.{mac}", signed_part(&changed));
            assert_eq!(
                fresh(&forged, &changed.dialer, NOW),
                Err(Refusal::BadSignature)
            );
        }
    }

    // TEST_SCENARIO: a text that is not exactly a ticket is refused before any signature is computed: a missing or extra field, another version, an id the runner would not name a machine or a key by, upper-case or short hex, a second spelling of the same expiry, an empty text and one past the length limit.
    #[test]
    fn a_text_that_is_not_a_ticket_is_refused() {
        let good = mint(&key(), &ticket());
        let parts: Vec<&str> = good.split('.').collect();
        let with = |at: usize, value: &str| {
            let mut changed = parts.clone();
            changed[at] = value;
            changed.join(".")
        };
        let long = "a".repeat(TEXT_LIMIT + 1);
        let upper_mac = parts[6].to_uppercase();
        let padded_expiry = format!("0{}", parts[5]);
        let cases = [
            String::new(),
            long,
            parts[..6].join("."),
            [&parts[..3], &parts[4..]].concat().join("."),
            format!("{good}.00"),
            with(0, "linkticket2"),
            with(0, "usagecap1"),
            with(1, "../etc"),
            with(1, ""),
            with(2, "Agent-X"),
            with(2, "a b"),
            with(3, ""),
            with(3, "Key_1"),
            with(4, "00"),
            with(4, "000102030405060708090A0B0C0D0E0F"),
            with(5, ""),
            with(5, "-1"),
            with(5, "1e9"),
            with(5, &padded_expiry),
            with(5, "9999999999999"),
            with(6, "00"),
            with(6, &upper_mac),
            format!("{good}\n"),
            format!(" {good}"),
        ];
        for text in cases {
            assert_eq!(
                fresh(&text, PARENT, NOW),
                Err(Refusal::Malformed),
                "{text:?}"
            );
        }
    }

    // TEST_SCENARIO: a spent nonce is forgotten once its ticket has expired, so the runner remembers only the tickets of the last minutes, and the expired ticket is refused by its expiry all the same.
    #[test]
    fn spent_nonces_are_forgotten_after_expiry() {
        let spent = Spent::default();
        let first = mint(&key(), &ticket());
        assert!(check(&key(), &spent, &first, PARENT, NOW).is_ok());
        assert_eq!(spent.remembered(), 1);
        let later = Ticket {
            nonce: "ff0102030405060708090a0b0c0d0e0f".into(),
            expires: NOW + 90,
            ..ticket()
        };
        assert!(check(&key(), &spent, &mint(&key(), &later), PARENT, NOW + 60).is_ok());
        assert_eq!(spent.remembered(), 1);
        assert_eq!(
            check(&key(), &spent, &first, PARENT, NOW + 60),
            Err(Refusal::Expired)
        );
    }

    // TEST_SCENARIO: a used ticket never opens a second link through the clock. One connection reads the clock in the ticket's last second and is overtaken by another that reads the next second and makes the runner forget the nonce; the late one is refused as expired, not admitted as new. The same holds when the host's clock is set back: the forgotten ticket stays expired, and a ticket signed for the earlier time is refused too until the clock catches up.
    #[test]
    fn a_forgotten_ticket_stays_expired_whatever_the_clock_says() {
        let spent = Spent::default();
        let first = mint(&key(), &ticket());
        assert!(check(&key(), &spent, &first, PARENT, NOW).is_ok());
        let other = Ticket {
            nonce: "ff0102030405060708090a0b0c0d0e0f".into(),
            expires: NOW + 60,
            ..ticket()
        };
        assert!(check(&key(), &spent, &mint(&key(), &other), PARENT, NOW + 30).is_ok());
        assert_eq!(spent.remembered(), 1);
        for clock in [NOW + 29, NOW, NOW - 1000, 0] {
            assert_eq!(
                check(&key(), &spent, &first, PARENT, clock),
                Err(Refusal::Expired)
            );
        }
        let signed_for_the_past = Ticket {
            nonce: "aa0102030405060708090a0b0c0d0e0f".into(),
            expires: NOW + 20,
            ..ticket()
        };
        assert_eq!(
            check(
                &key(),
                &spent,
                &mint(&key(), &signed_for_the_past),
                PARENT,
                NOW
            ),
            Err(Refusal::Expired)
        );
        assert_eq!(spent.remembered(), 1);
    }
}
