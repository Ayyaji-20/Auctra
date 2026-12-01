from utils.logger import redact_secrets, redact_url


def test_redact_secrets_masks_bearer_and_scraper_credential():
    credential = "ak_testkeyid1234567890abcdefghijklmnopqrstuvwxyz.testsecret1234567890abcdefghijklmnop"
    text = (
        f"Authorization: Bearer {credential} failed; "
        f"also raw {credential} in message"
    )
    redacted = redact_secrets(text)

    assert credential not in redacted
    assert "testsecret" not in redacted
    assert "Bearer REDACTED" in redacted
    assert "ak_REDACTED.REDACTED" in redacted


def test_redact_signed_url_and_userinfo():
    redacted = redact_url("https://username:password@assets.example/file?X-Amz-Signature=sign&X-Amz-Credential=cred&X-Amz-Security-Token=tok&version=2")
    assert all(secret not in redacted for secret in ("username", "password", "=sign", "=cred", "=tok"))
    assert "version=2" in redacted
