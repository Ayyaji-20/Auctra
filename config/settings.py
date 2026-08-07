from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    scraper_requests_per_second: float = 1.0
    http_timeout: float = 30.0
    http_retries: int = 4

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="allow",
    )

    def get_api_key(self, scraper_name: str) -> str | None:
        # Gets the API key configured for the specified scraper.
        # Returns None if no key is configured (e.g. for public scrapers).
        env_key = f"{scraper_name.lower()}_api_key"
        val = getattr(self, env_key, None)

        if not val and self.model_extra:
            val = self.model_extra.get(env_key) or self.model_extra.get(env_key.upper())

        return str(val) if val else None