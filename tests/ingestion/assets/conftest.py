"""Shared fixtures for ingestion asset upload tests."""

from __future__ import annotations

from services.auctra_api import AssetUploadUrlResult


def pending_mint_result(
    *,
    asset_id: str,
    storage_bucket: str,
    storage_key: str,
    content_type: str,
    created: bool = True,
) -> AssetUploadUrlResult:
    return AssetUploadUrlResult(
        asset_id=asset_id,
        storage_bucket=storage_bucket,
        storage_key=storage_key,
        upload_required=True,
        status="PENDING",
        upload_url="https://s3.example.com/upload",
        upload_method="PUT",
        upload_headers={"Content-Type": content_type},
        expires_at="2026-08-15T08:45:00Z",
        created=created,
    )


def reused_mint_result(
    *,
    asset_id: str,
    storage_bucket: str,
    storage_key: str,
    created: bool = False,
) -> AssetUploadUrlResult:
    return AssetUploadUrlResult(
        asset_id=asset_id,
        storage_bucket=storage_bucket,
        storage_key=storage_key,
        upload_required=False,
        status="COMPLETED",
        upload_url=None,
        upload_method=None,
        upload_headers=None,
        expires_at=None,
        created=created,
    )
