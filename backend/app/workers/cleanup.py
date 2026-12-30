from __future__ import annotations

import asyncio
import structlog

from app.core.repository import DatabaseRepository, utc_iso
from app.core.storage import ObjectStorageService

logger = structlog.get_logger(__name__)


async def run_cleanup_cycle(
    repo: DatabaseRepository,
    storage: ObjectStorageService | None = None,
) -> dict[str, int]:
    """Expires stale sessions/shares and deletes expired cloud S3 objects."""
    now_iso = utc_iso()
    expired_sessions = await repo.expire_stale_sessions(now_iso)
    expired_shares = await repo.delete_expired_shares(now_iso)
    expired_cloud = await repo.list_expired_cloud_transfers(now_iso)

    deleted_objects = 0
    for transfer in expired_cloud:
        key = transfer.get("cloud_object_key")
        if key and storage is not None:
            try:
                storage.delete_object(str(key))
                deleted_objects += 1
            except Exception as exc:
                logger.warning("cleanup.s3_delete_failed", object_key=key, error=str(exc))
        await repo.update_transfer(transfer["id"], {"status": "expired"})

    summary = {
        "expired_sessions": expired_sessions,
        "expired_shares": expired_shares,
        "deleted_cloud_objects": deleted_objects,
    }
    logger.info("cleanup.cycle_completed", **summary)
    return summary


async def cleanup_loop(
    repo: DatabaseRepository,
    storage: ObjectStorageService | None,
    interval_seconds: int = 300,
) -> None:
    while True:
        try:
            await run_cleanup_cycle(repo, storage)
        except Exception as exc:
            logger.error("cleanup.cycle_error", error=str(exc))
        await asyncio.sleep(interval_seconds)
