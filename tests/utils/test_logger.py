from utils.logger import redact_secrets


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
