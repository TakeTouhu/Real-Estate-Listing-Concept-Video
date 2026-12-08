# The Google APIs this code enables, and no other (ADR-0212 Decision 6). No
# scheduler, event, task, workflow, function, build or messaging API is
# enabled by this code (ADR-0054 Decision 7). A project may start with other
# services on; G1 compares them with this list. Turning one off on destroy
# would stop what depends on it, so destroying the code leaves them on.
resource "google_project_service" "this" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "dns.googleapis.com",
    "iam.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com",
    "sqladmin.googleapis.com",
    "storage.googleapis.com",
  ])

  service            = each.value
  disable_on_destroy = false
}
