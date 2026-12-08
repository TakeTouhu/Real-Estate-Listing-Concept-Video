# The web service and its ClamAV sidecar (ADR-0219), planned only with
# workloads on (C-17). It runs as the web account. The web container runs
# the image's own entrypoint, no command or args (ADR-0175 Decision 5; P3).
# Its environment is exactly infra/policy/web-env.json (P14): each secret by
# reference to its container and a version number, never a value (P2). The
# sidecar is our ClamAV image with no port, setting or command of its own;
# clamd answers on 127.0.0.1:3310 inside the instance (C-25; P9), and the web
# container starts once clamd's startup probe passes. The time values are the
# plan's V1 to V6, accepted by the owner with PT-10 Q6 and Q8
# (infra/approved-values.json). Its ingress is Google's "Internal and Cloud
# Load Balancing": no direct internet request to run.app, but internal
# traffic and any Google Cloud load balancer, an external one included.
# Since PT-10a11 the run.app address is off and the invoker check is off, so
# a request needs no Google identity: the app signs its users in itself, and
# only the load balancer of load-balancer.tf reaches it from outside (P4).
# Since PT-11b5 the web container mounts the database server's CA read-only
# from its secret at a version's number, the one volume P3 admits.
resource "google_cloud_run_v2_service" "web" {
  count                = var.workloads ? 1 : 0
  name                 = "vtv-web"
  location             = var.region
  deletion_protection  = true
  ingress              = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  default_uri_disabled = true
  invoker_iam_disabled = true

  template {
    service_account                  = google_service_account.web.email
    timeout                          = "300s"
    max_instance_request_concurrency = var.web_concurrency

    scaling {
      min_instance_count = var.web_min_instances
      max_instance_count = var.web_max_instances
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.this.id
        subnetwork = google_compute_subnetwork.run.id
      }
    }

    # The database server's CA (ADR-0228), one item at its version's number,
    # never latest, at the directory each address's sslcert names. Mode 292
    # is octal 0444: read, never written or run, by the image's user 1000,
    # as Cloud Run sets no owner (inferred). Secret volumes are read-only.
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
      name       = "web"
      image      = var.web_image
      depends_on = ["clamav"]

      ports {
        container_port = 3000
      }
      resources {
        limits   = { cpu = var.web_cpu, memory = var.web_memory }
        cpu_idle = !var.web_cpu_always_allocated
      }
      startup_probe {
        initial_delay_seconds = 0
        timeout_seconds       = 1
        period_seconds        = 5
        failure_threshold     = 12
        http_get {
          path = "/api/health"
          port = 3000
        }
      }
      volume_mounts {
        name       = "database-server-ca"
        mount_path = "/database-server-ca"
      }

      env {
        name  = "APP_BASE_URL"
        value = format("https://%s", var.domain)
      }
      env {
        name  = "FORWARDED_FOR_TRUSTED_ENTRIES"
        value = tostring(var.forwarded_for_trusted_entries)
      }
      env {
        name  = "GOOGLE_CLOUD_STORAGE_BUCKET"
        value = google_storage_bucket.content.name
      }
      env {
        name  = "CLAMAV_HOST"
        value = "127.0.0.1"
      }
      env {
        name  = "CLAMAV_PORT"
        value = "3310"
      }
      env {
        name  = "SMTP_HOST"
        value = var.smtp_host
      }
      env {
        name  = "SMTP_PORT"
        value = tostring(var.smtp_port)
      }
      env {
        name  = "SMTP_TLS"
        value = var.smtp_tls
      }
      env {
        name  = "SMTP_EHLO_NAME"
        value = var.smtp_ehlo_name
      }
      env {
        name  = "EMAIL_FROM"
        value = var.email_from
      }
      # Whole milliseconds, which Next.js's server.js reads (V2, P10).
      env {
        name  = "KEEP_ALIVE_TIMEOUT"
        value = "620000"
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["database-url-web"].secret_id
            version = var.secret_versions["database-url-web"]
          }
        }
      }
      env {
        name = "HEALTHCHECK_API_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["healthcheck-api-token"].secret_id
            version = var.secret_versions["healthcheck-api-token"]
          }
        }
      }
      env {
        name = "MFA_SECRET_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["mfa-secret-key"].secret_id
            version = var.secret_versions["mfa-secret-key"]
          }
        }
      }
      env {
        name = "SESSION_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["session-secret"].secret_id
            version = var.secret_versions["session-secret"]
          }
        }
      }
      env {
        name = "SMTP_PASSWORD"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["smtp-password"].secret_id
            version = var.secret_versions["smtp-password"]
          }
        }
      }
      env {
        name = "SMTP_USER"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["smtp-user"].secret_id
            version = var.secret_versions["smtp-user"]
          }
        }
      }
      env {
        name = "STORAGE_SIGNING_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.this["storage-signing-secret"].secret_id
            version = var.secret_versions["storage-signing-secret"]
          }
        }
      }
    }

    containers {
      name  = "clamav"
      image = var.clamav_image

      resources {
        limits   = { cpu = var.clamav_cpu, memory = var.clamav_memory }
        cpu_idle = !var.web_cpu_always_allocated
      }
      startup_probe {
        initial_delay_seconds = 0
        timeout_seconds       = 1
        period_seconds        = 5
        failure_threshold     = 36
        tcp_socket {
          port = 3310
        }
      }
    }
  }
}
