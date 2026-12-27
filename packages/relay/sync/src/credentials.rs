use sha2::{Digest, Sha256};

pub const PRODUCTION_RELAY: &str = include_str!("../../production-url.txt").trim_ascii();

/// Both sides keep their own bearer and the digest of the opposite bearer.
/// The pair's Noise PSK must be generated independently.
pub fn public_tokens(left: &[u8; 32], right: &[u8; 32]) -> [String; 2] {
    let token = |own: &[u8; 32], other: &[u8; 32]| {
        format!(
            "{}.{}",
            hex::encode(own),
            hex::encode(Sha256::digest(other))
        )
    };
    [token(left, right), token(right, left)]
}

fn digest(secret: &str) -> Option<String> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(secret, &mut bytes).ok()?;
    Some(hex::encode(Sha256::digest(bytes)))
}

pub(crate) fn valid(token: &str, key: &str) -> bool {
    let valid_part = |part: &str| {
        part.len() == 64
            && part.bytes().all(|c| c.is_ascii_hexdigit())
            && !part.eq_ignore_ascii_case(key)
    };
    match token.split_once('.') {
        None => valid_part(token),
        Some((own, partner)) => {
            valid_part(own)
                && valid_part(partner)
                && digest(own).is_some_and(|hash| !hash.eq_ignore_ascii_case(partner))
        }
    }
}

pub(crate) fn reciprocal(left: &str, right: &str) -> bool {
    match (left.split_once('.'), right.split_once('.')) {
        (None, None) => !left.eq_ignore_ascii_case(right),
        (Some((a, expected_b)), Some((b, expected_a))) => {
            digest(a).is_some_and(|hash| hash.eq_ignore_ascii_case(expected_a))
                && digest(b).is_some_and(|hash| hash.eq_ignore_ascii_case(expected_b))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_pair_authentication_uses_raw_bytes_and_distinct_secrets() {
        let [left, right] = public_tokens(&[1; 32], &[2; 32]);
        let key = hex::encode([3; 32]);
        assert!(valid(&left, &key));
        assert!(valid(&right, &key));
        assert!(reciprocal(&left, &right.to_uppercase()));
        assert!(!reciprocal(&left, &left));
        assert!(!reciprocal(&left, &hex::encode([2; 32])));
        assert!(!reciprocal(&left, &public_tokens(&[3; 32], &[2; 32])[1]));
        assert!(!valid(&left, &hex::encode([1; 32])));
        assert!(!valid(&left, &left[65..]));
        assert!(!valid(&public_tokens(&[4; 32], &[4; 32])[0], &key));
        for token in ["", "12.34", &left[..128], &format!("{left}.")] {
            assert!(!valid(token, &key));
        }
    }
}
