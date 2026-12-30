from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Protocol

import boto3
from botocore.config import Config as BotoConfig

from app.core.config import Settings

DEFAULT_MULTIPART_PART_BYTES = 8 * 1024 * 1024  # 8 MiB (S3 requires >= 5 MiB except last part)


@dataclass(frozen=True)
class MultipartUploadInit:
    upload_id: str
    object_key: str
    part_size_bytes: int
    parts: list[dict[str, object]]


class ObjectStorageService(Protocol):
    def initiate_multipart_upload(
        self,
        object_key: str,
        size_bytes: int,
        mime_type: str,
    ) -> MultipartUploadInit: ...

    def complete_multipart_upload(
        self,
        object_key: str,
        upload_id: str,
        parts: list[dict[str, object]],
    ) -> None: ...

    def abort_multipart_upload(self, object_key: str, upload_id: str) -> None: ...

    def generate_download_url(self, object_key: str, filename: str) -> str: ...

    def delete_object(self, object_key: str) -> None: ...


class S3StorageService:
    """S3-compatible object storage service generating short-lived presigned URLs."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url or None,
            region_name=settings.s3_region,
            aws_access_key_id=settings.s3_access_key_id or None,
            aws_secret_access_key=settings.s3_secret_access_key or None,
            config=BotoConfig(signature_version="s3v4"),
        )
        self._bucket = settings.s3_bucket_name

    def initiate_multipart_upload(
        self,
        object_key: str,
        size_bytes: int,
        mime_type: str,
    ) -> MultipartUploadInit:
        part_size = DEFAULT_MULTIPART_PART_BYTES
        total_parts = max(1, math.ceil(size_bytes / part_size))
        resp = self._client.create_multipart_upload(
            Bucket=self._bucket,
            Key=object_key,
            ContentType=mime_type or "application/octet-stream",
        )
        upload_id = resp["UploadId"]
        parts: list[dict[str, object]] = []
        for part_number in range(1, total_parts + 1):
            url = self._client.generate_presigned_url(
                ClientMethod="upload_part",
                Params={
                    "Bucket": self._bucket,
                    "Key": object_key,
                    "UploadId": upload_id,
                    "PartNumber": part_number,
                },
                ExpiresIn=self._settings.s3_presigned_upload_ttl_seconds,
            )
            parts.append({"part_number": part_number, "presigned_url": url})

        return MultipartUploadInit(
            upload_id=upload_id,
            object_key=object_key,
            part_size_bytes=part_size,
            parts=parts,
        )

    def complete_multipart_upload(
        self,
        object_key: str,
        upload_id: str,
        parts: list[dict[str, object]],
    ) -> None:
        formatted = [
            {"PartNumber": int(p["part_number"]), "ETag": str(p["etag"])}
            for p in sorted(parts, key=lambda item: int(item["part_number"]))
        ]
        self._client.complete_multipart_upload(
            Bucket=self._bucket,
            Key=object_key,
            UploadId=upload_id,
            MultipartUpload={"Parts": formatted},
        )

    def abort_multipart_upload(self, object_key: str, upload_id: str) -> None:
        self._client.abort_multipart_upload(
            Bucket=self._bucket,
            Key=object_key,
            UploadId=upload_id,
        )

    def generate_download_url(self, object_key: str, filename: str) -> str:
        safe_name = filename.replace('"', "")
        return self._client.generate_presigned_url(
            ClientMethod="get_object",
            Params={
                "Bucket": self._bucket,
                "Key": object_key,
                "ResponseContentDisposition": f'attachment; filename="{safe_name}"',
            },
            ExpiresIn=self._settings.s3_presigned_download_ttl_seconds,
        )

    def delete_object(self, object_key: str) -> None:
        self._client.delete_object(Bucket=self._bucket, Key=object_key)
