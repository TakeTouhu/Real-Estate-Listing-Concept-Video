# The load balancer (ADR-0219, "Built in PT-10a11"), planned only with
# workloads on, like the service it fronts (C-17). One global external
# Application Load Balancer, the owner's answer to PT-10 Q5(a): TLS ends at
# Google's site nearest the user and nothing is stored there; no CDN and no
# backend bucket (C-14). Port 443 serves the web service through a serverless
# NEG in the region; port 80 only redirects to HTTPS. Logging is off, so no
# request address with a signed token is kept here (C-14). The keep-alive and
# draining values are the owner's answer to PT-10 Q9 (V7, V7b, V8b); no retry
# policy, outlier detection or Cloud Armor policy is written (V9 to V11), and
# the backend timeout is Google's fixed one (V8). The certificate is
# Google-managed for var.domain; the owner's DNS points var.domain at the
# address, outside this code (T2). P4 holds the whole of it.
resource "google_compute_region_network_endpoint_group" "web" {
  count                 = var.workloads ? 1 : 0
  name                  = "vtv-web-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.web[0].name
  }
}

resource "google_compute_backend_service" "web" {
  count                           = var.workloads ? 1 : 0
  name                            = "vtv-web-backend"
  load_balancing_scheme           = "EXTERNAL_MANAGED"
  enable_cdn                      = false
  connection_draining_timeout_sec = 300

  backend {
    group = google_compute_region_network_endpoint_group.web[0].id
  }
  log_config {
    enable = false
  }
}

resource "google_compute_url_map" "web" {
  count           = var.workloads ? 1 : 0
  name            = "vtv-web"
  default_service = google_compute_backend_service.web[0].id
}

resource "google_compute_url_map" "redirect" {
  count = var.workloads ? 1 : 0
  name  = "vtv-web-redirect"

  default_url_redirect {
    https_redirect = true
    strip_query    = false
  }
}

resource "google_compute_ssl_policy" "web" {
  count           = var.workloads ? 1 : 0
  name            = "vtv-web-tls"
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_managed_ssl_certificate" "web" {
  count = var.workloads ? 1 : 0
  name  = "vtv-web-cert"

  managed {
    domains = [var.domain]
  }
}

resource "google_compute_target_https_proxy" "web" {
  count                       = var.workloads ? 1 : 0
  name                        = "vtv-web-https"
  url_map                     = google_compute_url_map.web[0].id
  ssl_certificates            = [google_compute_managed_ssl_certificate.web[0].id]
  ssl_policy                  = google_compute_ssl_policy.web[0].id
  http_keep_alive_timeout_sec = 610
  tls_early_data              = "DISABLED"
}

resource "google_compute_target_http_proxy" "redirect" {
  count                       = var.workloads ? 1 : 0
  name                        = "vtv-web-http"
  url_map                     = google_compute_url_map.redirect[0].id
  http_keep_alive_timeout_sec = 610
}

resource "google_compute_global_address" "web" {
  count = var.workloads ? 1 : 0
  name  = "vtv-web-address"
}

resource "google_compute_global_forwarding_rule" "https" {
  count                 = var.workloads ? 1 : 0
  name                  = "vtv-web-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.web[0].id
  port_range            = "443"
  target                = google_compute_target_https_proxy.web[0].id
}

resource "google_compute_global_forwarding_rule" "http" {
  count                 = var.workloads ? 1 : 0
  name                  = "vtv-web-http"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.web[0].id
  port_range            = "80"
  target                = google_compute_target_http_proxy.redirect[0].id
}
