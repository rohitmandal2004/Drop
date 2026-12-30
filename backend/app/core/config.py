from functools import lru_cache
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    droplink_env: str = Field(default="development", alias="DROPLINK_ENV")
    backend_host: str = Field(default="0.0.0.0", alias="BACKEND_HOST")
    backend_port: int = Field(default=8000, alias="BACKEND_PORT")
    cors_origins: str = Field(
        default="http://localhost:5173,http://localhost:1420,tauri://localhost",
        alias="CORS_ORIGINS",
    )

    supabase_url: str = Field(default="", alias="SUPABASE_URL")
    supabase_anon_key: str = Field(default="", alias="SUPABASE_ANON_KEY")
    supabase_service_role_key: str = Field(default="", alias="SUPABASE_SERVICE_ROLE_KEY")
    supabase_jwt_secret: str = Field(default="", alias="SUPABASE_JWT_SECRET")

    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")

    s3_endpoint_url: str = Field(default="", alias="S3_ENDPOINT_URL")
    s3_region: str = Field(default="us-east-1", alias="S3_REGION")
    s3_bucket_name: str = Field(default="droplink-transfers", alias="S3_BUCKET_NAME")
    s3_access_key_id: str = Field(default="", alias="S3_ACCESS_KEY_ID")
    s3_secret_access_key: str = Field(default="", alias="S3_SECRET_ACCESS_KEY")
    s3_presigned_upload_ttl_seconds: int = Field(default=900, alias="S3_PRESIGNED_UPLOAD_TTL_SECONDS")
    s3_presigned_download_ttl_seconds: int = Field(default=600, alias="S3_PRESIGNED_DOWNLOAD_TTL_SECONDS")
    cloud_object_default_ttl_hours: int = Field(default=24, alias="CLOUD_OBJECT_DEFAULT_TTL_HOURS")

    stun_urls: str = Field(default="stun:stun.l.google.com:19302", alias="STUN_URLS")
    turn_urls: str = Field(default="", alias="TURN_URLS")
    turn_shared_secret: str = Field(default="", alias="TURN_SHARED_SECRET")
    turn_credential_ttl_seconds: int = Field(default=3600, alias="TURN_CREDENTIAL_TTL_SECONDS")

    pairing_code_ttl_seconds: int = Field(default=300, alias="PAIRING_CODE_TTL_SECONDS")
    qr_token_ttl_seconds: int = Field(default=300, alias="QR_TOKEN_TTL_SECONDS")
    max_cloud_file_bytes: int = Field(default=5 * 1024 * 1024 * 1024, alias="MAX_CLOUD_FILE_BYTES")
    rate_limit_pairing_per_minute: int = Field(default=15, alias="RATE_LIMIT_PAIRING_PER_MINUTE")
    rate_limit_api_per_minute: int = Field(default=120, alias="RATE_LIMIT_API_PER_MINUTE")

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
