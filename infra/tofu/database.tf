# The one Cloud SQL instance and its one database (ADR-0216; P15): PostgreSQL
# 16 on the Enterprise edition, written, since unset means Enterprise Plus, a
# cost nobody approved. Private IP only, on the network's peered range, so it
# waits for the peering; encrypted connections only. Both deletion guards are
# on, OpenTofu's and Google's, and an apply that would destroy the instance or
# drop the database fails while the state holds PREVENT. No Query Insights,
# which would keep query text. No user and no password: either would sit in
# the state, so a person makes the roles at G1. Tier, availability and disk
# size are inputs (PT-10 Q12). The backup and maintenance values are the
# owner's answer to PT-10 Q3 (V16 to V22, infra/approved-values.json); no
# time-limit flag is written. pgaudit is on and records nothing until a
# person sets it on the break-glass role at G1 (C-24, V29c; ADR-0217). The
# server CA mode is Google's shared CA, written so no default can choose it:
# its server certificate names the instance's DNS name (inferred), which
# Prisma's strict mode checks (ADR-0226, ADR-0229; P15). No CA pool: that is
# the customer's own CA mode's.
resource "google_sql_database_instance" "main" {
  name                = "vtv-postgres"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = true
  deletion_policy     = "PREVENT"
  settings {
    edition                     = "ENTERPRISE"
    tier                        = var.sql_tier
    availability_type           = var.sql_availability_type
    disk_size                   = var.sql_disk_gb
    deletion_protection_enabled = true
    retain_backups_on_delete    = true
    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.this.id
      ssl_mode        = "ENCRYPTED_ONLY"
      server_ca_mode  = "GOOGLE_MANAGED_CAS_CA"
    }
    backup_configuration {
      enabled                        = true
      start_time                     = "18:00"
      location                       = var.region
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7
      backup_retention_settings {
        retained_backups = 7
        retention_unit   = "COUNT"
      }
    }
    final_backup_config {
      enabled        = true
      retention_days = 30
    }
    maintenance_window {
      day          = 7
      hour         = 18
      update_track = "stable"
    }
    insights_config {
      query_insights_enabled = false
    }
    database_flags {
      name  = "cloudsql.enable_pgaudit"
      value = "on"
    }
    database_flags {
      name  = "pgaudit.log"
      value = "none"
    }
  }
  depends_on = [google_service_networking_connection.private_services]
}

resource "google_sql_database" "main" {
  name            = "vtavision"
  instance        = google_sql_database_instance.main.name
  deletion_policy = "PREVENT"
}
