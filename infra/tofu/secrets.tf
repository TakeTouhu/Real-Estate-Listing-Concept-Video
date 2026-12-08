# The ten secret containers (ADR-0215, "Built in PT-10a5"; P2), each kept in
# the region; the tenth, database-server-ca, holds the database server's CA
# certificate, public but delivered like the rest (ADR-0228). Containers
# only: no version and no value, so no secret reaches this code, a plan or
# the state. A person adds each value at G1, outside the repository. No
# rotation or topic, which would send a timed message. No expiry and no
# delayed destroy (V28, the owner's answer to PT-10 Q2). No provider key has
# a container.
resource "google_secret_manager_secret" "this" {
  for_each = toset([
    "database-server-ca",
    "database-url-migrate",
    "database-url-ops",
    "database-url-web",
    "healthcheck-api-token",
    "mfa-secret-key",
    "session-secret",
    "smtp-password",
    "smtp-user",
    "storage-signing-secret",
  ])

  secret_id = each.value

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}
