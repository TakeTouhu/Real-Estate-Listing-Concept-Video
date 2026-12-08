# The inputs. None has a default: the real values are written at G1, in a
# file outside this repository (ADR-0212 Decision 2). A later milestone adds
# the inputs its resources use, each with no default.

variable "project_id" {
  description = "The Google Cloud project's id."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be 6 to 30 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "region" {
  description = "The one region every location is derived from."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z]+-[a-z]+[0-9]+$", var.region))
    error_message = "region must be a region name, with no zone."
  }
}

variable "domain" {
  description = "The public host name the application is served at."
  type        = string
  nullable    = false

  validation {
    condition = (
      length(var.domain) <= 253 &&
      can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", var.domain))
    )
    error_message = "domain must be a lowercase host name, with no scheme, port or path."
  }
}

variable "environment" {
  description = "Names and labels only: staging or production."
  type        = string
  nullable    = false

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "ops_runners" {
  description = "Who may run the ops job: the owner and at most one named delegate (ADR-0207 Q1)."
  type        = list(string)
  nullable    = false

  validation {
    condition = (
      length(var.ops_runners) >= 1 && length(var.ops_runners) <= 2 &&
      length(distinct(var.ops_runners)) == length(var.ops_runners)
    )
    error_message = "ops_runners must hold one or two different principals."
  }

  validation {
    condition = alltrue([
      for runner in var.ops_runners : can(regex("^user:[^@:[:space:]]+@[^@:[:space:]]+$", runner))
    ])
    error_message = "Each of ops_runners must be one person, user:name@host."
  }
}
variable "alert_recipients" {
  description = "Who receives the alert emails: the owner's answer, written at G1 (ADR-0223 Decision 8)."
  type        = list(string)
  nullable    = false

  validation {
    condition = (
      length(var.alert_recipients) >= 1 && length(var.alert_recipients) <= 16 &&
      length(distinct(var.alert_recipients)) == length(var.alert_recipients)
    )
    error_message = "alert_recipients must hold 1 to 16 different addresses."
  }

  validation {
    condition = alltrue([
      for recipient in var.alert_recipients : can(regex("^[^@:/[:space:]]+@[^@:/[:space:]]+$", recipient))
    ])
    error_message = "Each of alert_recipients must be one address, name@host, with no prefix."
  }
}
variable "sql_tier" {
  description = "The Cloud SQL machine tier: a dedicated-core Enterprise tier (PT-10 Q12)."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^db-custom-[1-9][0-9]*-[1-9][0-9]*$", var.sql_tier))
    error_message = "sql_tier must be a dedicated-core tier, db-custom-<vCPUs>-<MiB>."
  }
}
variable "sql_availability_type" {
  description = "Cloud SQL in one zone or two (PT-10 Q12)."
  type        = string
  nullable    = false
  validation {
    condition     = contains(["ZONAL", "REGIONAL"], var.sql_availability_type)
    error_message = "sql_availability_type must be ZONAL or REGIONAL."
  }
}
variable "sql_disk_gb" {
  description = "The Cloud SQL disk's size in GB (PT-10 Q12)."
  type        = number
  nullable    = false
  validation {
    condition     = var.sql_disk_gb >= 10 && floor(var.sql_disk_gb) == var.sql_disk_gb
    error_message = "sql_disk_gb must be a whole number of at least 10."
  }
}
variable "workloads" {
  description = "Whether the web service, load balancer and jobs are planned: off for G1's first apply (C-17)."
  type        = bool
  nullable    = false
}
variable "web_image" {
  description = "The web image, by digest."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.web_image))
    error_message = "web_image must name an image by its sha256 digest alone, with no tag."
  }
}
variable "clamav_image" {
  description = "Our ClamAV image (infra/clamav), by digest: the web service's sidecar."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.clamav_image))
    error_message = "clamav_image must name an image by its sha256 digest alone, with no tag."
  }
}
variable "migrate_image" {
  description = "The migrate image (packages/database), by digest: the migrate job's."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.migrate_image))
    error_message = "migrate_image must name an image by its sha256 digest alone, with no tag."
  }
}
variable "ops_image" {
  description = "The ops image (apps/ops), by digest: the ops job's."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.ops_image))
    error_message = "ops_image must name an image by its sha256 digest alone, with no tag."
  }
}
variable "first_deployment_checks" {
  description = "Whether the first-deployment check job is planned: on for G1 alone, in staging alone (ADR-0230)."
  type        = bool
  nullable    = false
  validation {
    condition     = !var.first_deployment_checks || var.environment == "staging"
    error_message = "first_deployment_checks may be true only when environment is staging."
  }
}
variable "checks_image" {
  description = "The check image (apps/ops/checks.Dockerfile), by digest: the check job's."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.checks_image))
    error_message = "checks_image must name an image by its sha256 digest alone, with no tag."
  }
}
variable "secret_versions" {
  description = "Each secret container's version the services read, a number a person adds at G1 (C10)."
  type        = map(string)
  nullable    = false
  validation {
    condition     = alltrue([for name, version in var.secret_versions : can(regex("^[1-9][0-9]{0,8}$", version))])
    error_message = "Each of secret_versions must be a version's number, never latest."
  }
}
variable "forwarded_for_trusted_entries" {
  description = "How many X-Forwarded-For entries our own infrastructure writes, measured at G1 (ADR-0170)."
  type        = number
  nullable    = false
  validation {
    condition     = contains([1, 2, 3, 4, 5], var.forwarded_for_trusted_entries)
    error_message = "forwarded_for_trusted_entries must be a whole number from 1 to 5."
  }
}
variable "smtp_host" {
  description = "The SMTP server's DNS name (ADR-0168)."
  type        = string
  nullable    = false
}
variable "smtp_port" {
  description = "The SMTP server's port: 465 or 587."
  type        = number
  nullable    = false
  validation {
    condition     = contains([465, 587], var.smtp_port)
    error_message = "smtp_port must be 465 or 587."
  }
}
variable "smtp_tls" {
  description = "implicit or starttls (ADR-0167)."
  type        = string
  nullable    = false
  validation {
    condition     = contains(["implicit", "starttls"], var.smtp_tls)
    error_message = "smtp_tls must be implicit or starttls."
  }
}
variable "smtp_ehlo_name" {
  description = "The DNS name the web app gives in EHLO (ADR-0166)."
  type        = string
  nullable    = false
}
variable "email_from" {
  description = "The sender's one plain address, in lower case."
  type        = string
  nullable    = false
}
variable "web_cpu" {
  description = "The web container's CPU limit (PT-10 Q12)."
  type        = string
  nullable    = false
}
variable "web_memory" {
  description = "The web container's memory limit (PT-10 Q12)."
  type        = string
  nullable    = false
}
variable "clamav_cpu" {
  description = "The ClamAV sidecar's CPU limit (PT-10 Q12)."
  type        = string
  nullable    = false
}
variable "clamav_memory" {
  description = "The ClamAV sidecar's memory limit (PT-10 Q12)."
  type        = string
  nullable    = false
}
variable "web_min_instances" {
  description = "The fewest instances kept running (PT-10 Q12)."
  type        = number
  nullable    = false
}
variable "web_max_instances" {
  description = "The most instances (PT-10 Q12)."
  type        = number
  nullable    = false
}
variable "web_concurrency" {
  description = "The most requests one instance takes at once (PT-10 Q12)."
  type        = number
  nullable    = false
}
variable "web_cpu_always_allocated" {
  description = "Whether CPU is kept between requests, billed by instance (T4, G1's)."
  type        = bool
  nullable    = false
}
