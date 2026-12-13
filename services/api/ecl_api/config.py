"""Service configuration, read from environment variables (never from code)."""

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ECL_", env_file=".env", extra="ignore")

    # Database: the API logs in as the restricted ecl_api role and switches to "authenticated"
    # per request, so row level security applies to every query.
    database_url: str = "postgresql://ecl_api:ecl_api_local_dev@127.0.0.1:54322/postgres"
    db_pool_min: int = 1
    db_pool_max: int = 10

    # Supabase endpoints
    supabase_url: str = "http://127.0.0.1:54321"
    supabase_publishable_key: str = Field(default="", description="Public (anon) key, used with user JWTs")
    # Used ONLY to call the Auth admin invite endpoint after the caller is verified as an admin.
    # Never used for database access or storage reads.
    supabase_secret_key: str = Field(default="", description="Server-side secret key for Auth invites")

    jwt_audience: str = "authenticated"
    # Optional HS256 secret for projects still on symmetric JWT signing. Asymmetric (JWKS) is preferred.
    jwt_hs256_secret: str = ""

    web_origin: str = "http://localhost:3000"
    invite_redirect_url: str = "http://localhost:3000/auth/accept-invite"
    max_upload_bytes: int = 50 * 1024 * 1024
    storage_bucket: str = "client-files"

    @property
    def jwt_issuer(self) -> str:
        return f"{self.supabase_url.rstrip('/')}/auth/v1"

    @property
    def jwks_url(self) -> str:
        return f"{self.jwt_issuer}/.well-known/jwks.json"


@lru_cache
def get_settings() -> Settings:
    return Settings()
