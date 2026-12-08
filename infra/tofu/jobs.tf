# The migrate and ops jobs (ADR-0220), planned only with workloads on, like the
# web service (C-17). One task, never in parallel, never destroyed by an apply,
# sending private ranges into the network as the service does. Each runs as its
# own account (ADR-0215) and its one environment name is DATABASE_URL, from its
# own secret by reference at the version number var.secret_versions gives
# (C-10). Neither image's entrypoint is overridden: the migrate image runs its
# own `migrate deploy`, never with Prisma's advisory lock off (ADR-0192
# Decision 3), and the ops job stores no arguments, an operator giving them for
# each run (ADR-0206 Decision 4; P3). No execution token is written, so no apply
# starts a run (P1). The retries and task timeouts are the owner's: V12 and V13
# (ADR-0207 Q9), V14 and V15 (PT-10 Q10), each recorded in ADR-0220. Who may run
# the ops job is PT-10a12b's.
# Since PT-11b5 each container mounts the database server's CA read-only, as
# the web container does (web.tf; P3).
resource "google_cloud_run_v2_job" "migrate" {
  count               = var.workloads ? 1 : 0
  name                = "vtv-migrate-job"
  location            = var.region
  deletion_protection = true

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.migrate.email
      max_retries     = 0
      timeout         = "1800s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.this.id
          subnetwork = google_compute_subnetwork.run.id
        }
      }

      volumes {
        name = "database-server-ca"
        secret {
          secret       = google_secret_manager_secret.this["database-server-ca"].secret_id
          default_mode = 292
          items {
            path    = "server-ca.pem"
            version = var.secret_versions["database-server-ca"]
            mode    = 292
          }
        }
      }

      containers {
        name  = "migrate"
        image = var.migrate_image

        volume_mounts {
          name       = "database-server-ca"
          mount_path = "/database-server-ca"
        }

        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this["database-url-migrate"].secret_id
              version = var.secret_versions["database-url-migrate"]
            }
          }
        }
      }
    }
  }
}

resource "google_cloud_run_v2_job" "ops" {
  count               = var.workloads ? 1 : 0
  name                = "vtv-ops-job"
  location            = var.region
  deletion_protection = true

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.ops.email
      max_retries     = 0
      timeout         = "300s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.this.id
          subnetwork = google_compute_subnetwork.run.id
        }
      }

      volumes {
        name = "database-server-ca"
        secret {
          secret       = google_secret_manager_secret.this["database-server-ca"].secret_id
          default_mode = 292
          items {
            path    = "server-ca.pem"
            version = var.secret_versions["database-server-ca"]
            mode    = 292
          }
        }
      }

      containers {
        name  = "ops"
        image = var.ops_image

        volume_mounts {
          name       = "database-server-ca"
          mount_path = "/database-server-ca"
        }

        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this["database-url-ops"].secret_id
              version = var.secret_versions["database-url-ops"]
            }
          }
        }
      }
    }
  }
}

# The first-deployment check job (PT-11a7, ADR-0230), planned only with workloads
# and first_deployment_checks both on, the latter refused by its own validation
# outside staging. It runs the check image's own entrypoint, with no command or
# arguments, as the web service's account, whose bucket role it measures (C-8):
# its target names Google and its bucket is the web's. It has no vpc_access, so
# no path to the database's network, no secret and no volume. No execution
# token is written, so no apply starts a run; a deployer starts its one run at
# G1. Its retries and task timeout are the owner's Q3 answer, V44 and V45, and
# an apply may destroy it: the input turned off removes it after G1.
resource "google_cloud_run_v2_job" "checks" {
  count               = var.workloads && var.first_deployment_checks ? 1 : 0
  name                = "vtv-checks-job"
  location            = var.region
  deletion_protection = false

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.web.email
      max_retries     = 0
      timeout         = "300s"

      containers {
        name  = "checks"
        image = var.checks_image

        env {
          name  = "FIRST_DEPLOYMENT_CHECK_TARGET"
          value = "google"
        }
        env {
          name  = "GOOGLE_CLOUD_STORAGE_BUCKET"
          value = google_storage_bucket.content.name
        }
      }
    }
  }
}
