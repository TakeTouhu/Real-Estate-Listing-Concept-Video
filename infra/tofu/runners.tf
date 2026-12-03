# Who may run the ops job (ADR-0220, "Built in PT-10a12b"; ADR-0206 Decision 4;
# ADR-0207 Q1; P6 and P8). The runner role holds exactly the CTO's provisional
# set C-16, names inferred: G1 proves or trims it through a new record, and it
# is never widened to a predefined role. It runs the job with arguments, which
# also admits an environment, task count or task timeout for that run: the
# owner's accepted residual risk (ADR-0207 Q1, PT-10 Q11). It holds no update,
# delete or policy permission.
resource "google_project_iam_custom_role" "ops_runner" {
  role_id = "vtvOpsRunner"
  title   = "Ops job runner"
  stage   = "GA"
  permissions = [
    "run.executions.get",
    "run.executions.list",
    "run.jobs.get",
    "run.jobs.run",
    "run.jobs.runWithOverrides",
    "run.operations.get",
  ]
}

# With workloads on, each of var.ops_runners, the owner and at most one
# delegate, may run the ops job alone, standing until PT-22a with no expiry
# (ADR-0207 Q1), and read the ops job's own record through the vtv-ops view
# alone: Google scopes a view's access by a project-level binding whose
# condition names the view (inferred; G1 proves it grants exactly the view).
# Nothing is bound on the migrate job, either job's account, a secret, the
# bucket or the project otherwise. Counted, so no address holds a runner.
resource "google_cloud_run_v2_job_iam_member" "ops_runners" {
  count    = var.workloads ? length(var.ops_runners) : 0
  location = var.region
  name     = google_cloud_run_v2_job.ops[0].name
  role     = format("projects/%s/roles/%s", var.project_id, google_project_iam_custom_role.ops_runner.role_id)
  member   = var.ops_runners[count.index]
}

resource "google_project_iam_member" "ops_view" {
  count   = var.workloads ? length(var.ops_runners) : 0
  project = var.project_id
  role    = "roles/logging.viewAccessor"
  member  = var.ops_runners[count.index]

  condition {
    title = "vtv-ops view alone"
    expression = format(
      "resource.name == \"%s/views/%s\"", google_logging_log_view.ops.bucket, google_logging_log_view.ops.name,
    )
  }
}
