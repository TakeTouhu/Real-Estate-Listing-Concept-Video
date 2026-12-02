# The one image repository (ADR-0215 Decision 3), in the region. A tag once
# pushed is never moved, and deploys name images by digest. No cleanup policy:
# the registry deletes nothing (V27, the owner's answer to PT-10 Q2). Images
# are pushed at G1 or G2, never by this code.
resource "google_artifact_registry_repository" "images" {
  repository_id = "vtv-images"
  location      = var.region
  format        = "DOCKER"
  mode          = "STANDARD_REPOSITORY"

  docker_config {
    immutable_tags = true
  }
}
