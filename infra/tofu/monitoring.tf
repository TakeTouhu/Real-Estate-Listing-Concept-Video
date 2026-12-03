# The alert email channels (ADR-0223 Decision 8, "Built in PT-10b3"; P17).
# With workloads on, one email channel for each of var.alert_recipients, the
# owner's answer written at G1 in the input file outside this repository;
# with it off, none. Each address comes from the input and count.index
# alone, never a literal; counted, never for_each, so no address is ever
# part of a resource's address. Email only: any other kind of channel needs
# a new record approved under ADR-0054 Decision 7 (ADR-0223 Decision 4).
# Nothing is applied before G1, which reads whether creating one sends mail.
resource "google_monitoring_notification_channel" "alert" {
  count        = var.workloads ? length(var.alert_recipients) : 0
  display_name = format("vtv-alerts-%d", count.index + 1)
  description  = "VTaVision alerts by email"
  type         = "email"
  labels = {
    email_address = var.alert_recipients[count.index]
  }
}

# The six counters M1 to M6 (ADR-0223, "Built in PT-10b4"; P17.2, P17.3),
# with workloads on, none off. Project-scoped, no bucket_name, so each counts
# the web's lines kept out of _Default (C-5; G1-40). A DELTA INT64 count of
# lines labelled by code or route alone; each filter names the service, the
# severity and the component, as monitoring.json lists it whole. M1 and M6
# leave out the codes a customer's file or address can give (C-7).
resource "google_logging_metric" "scan_failures" {
  count = var.workloads ? 1 : 0
  name  = "vtv-scan-failures"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"WARNING\" AND jsonPayload.component = \"malware-scan\"",
    "AND jsonPayload.message = \"A malware scan could not be completed\"",
    "AND NOT jsonPayload.code = \"CLAMAV_LIMITS_EXCEEDED\"",
  ])
  label_extractors = { code = "EXTRACT(jsonPayload.code)" }
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    labels { key = "code" }
  }
}

resource "google_logging_metric" "upload_request_failures" {
  count = var.workloads ? 1 : 0
  name  = "vtv-upload-request-failures"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"ERROR\" AND jsonPayload.component = \"request\"",
    "AND ((jsonPayload.message = \"A request failed\" AND jsonPayload.route = (",
    "\"POST /api/properties/[propertyId]/assets/upload-url\" OR \"PUT /api/storage/upload\" OR",
    "\"POST /api/assets/[assetId]/complete\" OR \"POST /api/assets/[assetId]/retry\"))",
    "OR (jsonPayload.message = \"Next.js answered a request that failed\" AND jsonPayload.route = (",
    "\"POST /api/properties/[propertyId]/assets/upload-url\" OR",
    "\"POST /api/assets/[assetId]/complete\" OR \"POST /api/assets/[assetId]/retry\")))",
  ])
  label_extractors = { route = "EXTRACT(jsonPayload.route)" }
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    labels { key = "route" }
  }
}

resource "google_logging_metric" "malware_found" {
  count = var.workloads ? 1 : 0
  name  = "vtv-malware-found"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"WARNING\" AND jsonPayload.component = \"assets\"",
    "AND jsonPayload.code = \"MALWARE_FOUND\"",
  ])
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_logging_metric" "image_failures" {
  count = var.workloads ? 1 : 0
  name  = "vtv-image-failures"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"WARNING\" AND jsonPayload.component = \"assets\"",
    "AND jsonPayload.code = \"IMAGE_NOT_PROCESSED\"",
  ])
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_logging_metric" "leftover_objects" {
  count = var.workloads ? 1 : 0
  name  = "vtv-leftover-objects"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"ERROR\" AND jsonPayload.component = \"assets\"",
    "AND jsonPayload.code = (\"ORIGINAL_NOT_DELETED\" OR \"DERIVATIVE_NOT_DELETED\")",
  ])
  label_extractors = { code = "EXTRACT(jsonPayload.code)" }
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    labels { key = "code" }
  }
}

resource "google_logging_metric" "email_failures" {
  count = var.workloads ? 1 : 0
  name  = "vtv-email-failures"
  filter = join(" ", [
    "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"vtv-web\"",
    "AND severity = \"WARNING\" AND jsonPayload.component = \"email\"",
    "AND jsonPayload.message = \"An email was not accepted for delivery\"",
    "AND NOT jsonPayload.code = \"EENVELOPE\"",
  ])
  label_extractors = { code = "EXTRACT(jsonPayload.code)" }
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    labels { key = "code" }
  }
}
