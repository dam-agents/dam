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

// UNIT_BOUNDARY_DESCRIPTION: HMAC-SHA256 as RFC 2104 defines it, over the sha2 crate the runner already links, rather than a new dependency for twenty lines. Pinned to RFC 4231's test vectors below.
fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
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
}
