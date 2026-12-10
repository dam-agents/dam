use sha2::{Digest, Sha256};

// UNIT_BOUNDARY_DESCRIPTION: the usage capability: what the controller gives the api-server in place of the runner's token, so the api-server can show a user their pools without being able to create, change or delete a machine. It is good only for the usage read, which names machine ids and sizes and nothing an agent wrote, so it carries no machine, nonce or expiry; it is an HMAC-SHA256 over the usage scope under a key derived from the token with a label of its own, so it is void once the token changes. Held to contract/usage-capability.json on both sides.

const USAGE_PREFIX: &str = "usagecap1";
const USAGE_KEY_LABEL: &[u8] = b"vm-runner usage capability key v1";
const USAGE_SCOPE: &[u8] = b"usage";

pub fn mint_usage(token: &[u8]) -> String {
    let mac = hmac_sha256(&hmac_sha256(token, USAGE_KEY_LABEL), USAGE_SCOPE);
    format!("{USAGE_PREFIX}.{}", hex::encode(mac))
}

pub fn verify_usage(token: &[u8], bearer: &str) -> bool {
    bearer.starts_with(USAGE_PREFIX)
        && crate::http::constant_time_eq(bearer.as_bytes(), mint_usage(token).as_bytes())
}

// UNIT_BOUNDARY_DESCRIPTION: the ticket key: what the controller gives the api-server so that it can give link tickets (crate::ticket) and close the links it no longer allows, without being able to create, change or delete a machine. Derived from the token under a label of its own, apart from the usage capability, so it is void once the token changes and neither one is the other.
const TICKET_KEY_LABEL: &[u8] = b"vm-runner ticket key v1";

pub fn ticket_key(token: &[u8]) -> [u8; 32] {
    hmac_sha256(token, TICKET_KEY_LABEL)
}

// UNIT_BOUNDARY_DESCRIPTION: the links capability: the bearer that lists the open links and closes them, and opens nothing else. The api-server derives it from the ticket key it holds. Closing a link only takes access away and the list names machine ids alone, so, like the usage capability, it carries no machine, nonce or expiry.
const LINKS_PREFIX: &str = "linkscap1";
const LINKS_SCOPE: &[u8] = b"links";

pub fn mint_links(token: &[u8]) -> String {
    let mac = hmac_sha256(&ticket_key(token), LINKS_SCOPE);
    format!("{LINKS_PREFIX}.{}", hex::encode(mac))
}

pub fn verify_links(token: &[u8], bearer: &str) -> bool {
    bearer.starts_with(LINKS_PREFIX)
        && crate::http::constant_time_eq(bearer.as_bytes(), mint_links(token).as_bytes())
}

// UNIT_BOUNDARY_DESCRIPTION: HMAC-SHA256 as RFC 2104 defines it, over the sha2 crate the runner already links, rather than a new dependency for twenty lines. Pinned to RFC 4231's test vectors below.
pub(crate) fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut block = [0u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let pad = |byte: u8| -> [u8; BLOCK] { block.map(|b| b ^ byte) };
    let inner = Sha256::new()
        .chain_update(pad(0x36))
        .chain_update(message)
        .finalize();
    Sha256::new()
        .chain_update(pad(0x5c))
        .chain_update(inner)
        .finalize()
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    // TEST_SCENARIO: the MAC is hand-written, so it is held to the published vectors: RFC 4231 cases 1 and 6, a short key and one longer than the block, which is hashed first.
    #[test]
    fn the_mac_is_hmac_sha256() {
        assert_eq!(
            hex::encode(hmac_sha256(&[0x0b; 20], b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(
            hex::encode(hmac_sha256(
                &[0xaa; 131],
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            )),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    // TEST_SCENARIO: the usage capability is minted in Go and checked in Rust, held together only by the shared document; it verifies under its own token, and not under another runner's token.
    #[test]
    fn a_usage_capability_is_what_the_contract_says() {
        let path = format!(
            "{}/contract/usage-capability.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let fixture: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let token = fixture["token"].as_str().unwrap();
        let capability = fixture["capability"].as_str().unwrap();
        assert_eq!(mint_usage(token.as_bytes()), capability);
        assert!(verify_usage(token.as_bytes(), capability));
        assert!(!verify_usage(b"other", capability));
    }

    // TEST_SCENARIO: the ticket key is derived in Go and used in TypeScript, and the links capability is derived from it in TypeScript, all held together only by the shared document; the runner derives the same from its token, the capability opens under that token alone, and the usage capability is not it.
    #[test]
    fn a_ticket_key_and_links_capability_are_what_the_contract_says() {
        let path = format!("{}/contract/link-ticket.json", env!("CARGO_MANIFEST_DIR"));
        let fixture: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let token = fixture["token"].as_str().unwrap().as_bytes();
        let links = fixture["linksCapability"].as_str().unwrap();
        assert_eq!(
            hex::encode(ticket_key(token)),
            fixture["ticketKey"].as_str().unwrap()
        );
        assert_eq!(mint_links(token), links);
        assert!(verify_links(token, links));
        assert!(!verify_links(b"other", links));
        assert!(!verify_links(token, &mint_usage(token)));
        assert!(!verify_usage(token, links));
    }
}
