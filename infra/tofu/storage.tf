# The one bucket every storage seam uses (ADR-0162 Decision 3; ADR-0215
# Decision 2, P5): private, in the region, and never destroyed by an apply.
# Uploads and downloads pass through the web app's signed links, so there is
# no CORS or website setting. Its delete settings are the owner's answer to
# PT-10 Q2 (V23 to V26, infra/approved-values.json): a deleted file stays
# restorable for 7 days, no versioning, no lifecycle rule, no retention.
resource "google_storage_bucket" "content" {
  name                        = format("%s-content", var.project_id)
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  deletion_policy             = "PREVENT"

  soft_delete_policy {
    retention_duration_seconds = 604800
  }

  versioning {
    enabled = false
  }
}
