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

    def get_api_key(self, scraper_name: str) -> str:
        # Gets the API key configured for the specified scraper.
        env_key = f"{scraper_name.lower()}_api_key"
        val = getattr(self, env_key, None)

        if not val and self.model_extra:
            val = self.model_extra.get(env_key) or self.model_extra.get(env_key.upper())

        if not val:
            raise ValueError(f"No API key configured for scraper: {scraper_name}")

        return str(val)