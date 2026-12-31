"""Check a reviewed one-VM plan. Only scheduled runs may submit jobs."""
import datetime as dt
import json
import os
import time
import oci
from oci.resource_manager import models

NAME = "flyleaf-production"
REGION = "ap-mumbai-1"
LABEL = "Flyleaf capacity "
OPERATIONS = {
    "get_job": "GetJob",
    "get_stack": "GetStack",
    "list_instances": "ListInstances",
    "list_jobs": "ListJobs",
    "get_job_tf_plan": "GetJobTfPlan",
    "get_job_logs": "GetJobLogs",
    "create_job": "CreateJob",
}
NOW = lambda: dt.datetime.now(dt.timezone.utc)

def check(condition, message):
    if not condition:
        raise SystemExit("Stopped. " + message)

def rows(fn, **kwargs):
    return oci.pagination.list_call_get_all_results(fn, **kwargs).data

def signature(rm, job, comp):
    check(job.operation == "PLAN" and job.lifecycle_state == "SUCCEEDED", "Review a successful Plan first.")
    plan = json.loads(rm.get_job_tf_plan(job.id, tf_plan_format="JSON").data.content)
    changes = [r for r in plan["resource_changes"] if r["change"]["actions"] != ["no-op"]
               and not (r.get("mode") == "data" and r["change"]["actions"] == ["read"])]
    check(len(changes) == 1 and changes[0]["type"] == "oci_core_instance"
          and changes[0]["change"]["actions"] == ["create"], "Expected only one new VM.")
    vm = changes[0]["change"]["after"]
    config = vm["shape_config"][0]
    disk = vm["source_details"][0]
    nic = vm["create_vnic_details"][0]
    check(vm["display_name"] == NAME and vm["compartment_id"] == comp
          and vm["shape"] == "VM.Standard.A1.Flex"
          and float(config["ocpus"]) == 2 and float(config["memory_in_gbs"]) == 12
          and disk["source_type"] == "image" and disk["source_id"]
          and float(disk["boot_volume_size_in_gbs"]) == 100
          and float(disk.get("boot_volume_vpus_per_gb") or 10) == 10
          and str(nic.get("assign_public_ip")).lower() == "false" and nic["subnet_id"]
          and vm["metadata"]["ssh_authorized_keys"] and plan.get("configuration")
          and not plan.get("errored"), "VM differs from expected Flyleaf settings.")
    return plan["configuration"], plan.get("variables"), vm

def capacity(logs):
    text = "\n".join(line.message or "" for line in logs).lower()
    errors = [line for line in logs if line.level == "ERROR"]
    return (len(errors) == 1 and "out of host capacity" in errors[0].message.lower()
            and "launchinstance" in text and "oci_core_instance" in text
            and not any(s in text for s in ["too many requests","toomanyrequests","notauthorized",
                                              "error saving state","failed to save state","limitexceeded"]))

def submit(rm, sid, plan=None):
    details = (models.CreatePlanJobOperationDetails() if plan is None else
               models.CreateApplyJobOperationDetails(execution_plan_strategy="FROM_PLAN_JOB_ID",
                                                     execution_plan_job_id=plan.id))
    job = rm.create_job(models.CreateJobDetails(stack_id=sid, display_name=LABEL+details.operation,
                        job_operation_details=details), retry_strategy=oci.retry.NoneRetryStrategy()).data
    for _ in range(16):
        time.sleep(20)
        job = rm.get_job(job.id).data
        if job.lifecycle_state in ("SUCCEEDED","FAILED","CANCELED"):
            return job
    raise SystemExit("Timeout. A job may still be running. Inspect OCI Jobs.")

def run(rm, compute, anchor_id, live):
    check(anchor_id.startswith("ocid1.ormjob.oc1.ap-mumbai-1."), "Check the Mumbai Plan OCID.")
    anchor = rm.get_job(anchor_id).data
    sid = anchor.stack_id
    stack = rm.get_stack(sid).data
    comp = stack.compartment_id
    check(stack.display_name == NAME and stack.lifecycle_state == "ACTIVE"
          and comp == os.environ["OCI_TENANCY"], "Wrong stack or compartment.")
    def exists():
        return any(vm.lifecycle_state != "TERMINATED" for vm in
                   rows(compute.list_instances, compartment_id=comp, display_name=NAME))
    def history():
        jobs = rows(rm.list_jobs, stack_id=sid)
        check(jobs and all(j.lifecycle_state in ("SUCCEEDED","CANCELED","FAILED") for j in jobs),
              "Job in progress or status unknown. Check OCI Jobs.")
        return sorted(jobs, key=lambda j:j.time_created)
    def within_window():
        check(0 <= (NOW()-anchor.time_created).total_seconds() <= 6*3600,
              "Plan outside the six-hour window. Review a new Plan.")
    def capacity_failure(job):
        check(job.operation == "APPLY" and job.lifecycle_state == "FAILED"
              and job.display_name == LABEL+"APPLY" and capacity(rows(rm.get_job_logs,job_id=job.id)),
              "Inspect the most recent job before continuing.")

    if exists():
        print("An instance already exists. No further requests.")
        return False
    jobs = history()
    latest = jobs[-1]
    within_window()
    expected = signature(rm, anchor, comp)
    prior = [j for j in jobs if j.operation == "APPLY" and j.time_created >= anchor.time_created]
    check(len(prior) < 12, "Attempt limit reached.")
    if latest.id != anchor.id:
        capacity_failure(latest)
    if not live:
        print("Read-only check passed. One A1 VM, 2 OCPUs, 12 GB, 100 GB. Public IPv4 off.")
        return False
    plan = anchor
    if latest.id != anchor.id:
        if (NOW() - latest.time_created).total_seconds() < 1200:
            print("Previous attempt too recent. Wait for the next schedule.")
            return True
        plan = submit(rm,sid)
        check(signature(rm,plan,comp) == expected, "Fresh plan differs from reviewed configuration.")
    check(history()[-1].id == plan.id and not exists(), "Job or VM state changed.")
    within_window()
    result = submit(rm,sid,plan)
    if result.lifecycle_state == "SUCCEEDED":
        print("Apply succeeded. Check Compute and networking.")
        return False
    capacity_failure(result)
    print("No host capacity. Only scheduled retries within the approved window are allowed.")
    return len(prior)+1 < 12

def diagnose(rm, compute, plan_id, stack_id):
    """Read access only. Never log a response body, identifier or exception text."""
    check(plan_id.startswith("ocid1.ormjob.oc1.ap-mumbai-1."), "Check the Mumbai Plan OCID.")
    calls = [
        ("ListInstances", lambda: compute.list_instances(compartment_id=os.environ["OCI_TENANCY"],
                                                          display_name=NAME, limit=1)),
        ("GetJob", lambda: rm.get_job(plan_id)),
        ("GetJobTfPlan", lambda: rm.get_job_tf_plan(plan_id, tf_plan_format="JSON")),
        ("GetJobLogs", lambda: rm.get_job_logs(plan_id, limit=1)),
    ]
    def probe(name, call):
        try:
            response = call()
            if name == "GetJobTfPlan":
                response.data.close()
            print(f"{name} HTTP {response.status}")
            return response
        except oci.exceptions.ServiceError as err:
            if err.status not in (403, 404):
                raise
            code = err.code if err.code in ("NotAuthorizedOrNotFound", "NotAuthorized", "NotFound",
                                             "Forbidden", "AuthorizationFailed") else "other"
            print(f"{name} HTTP {err.status} {code}")
            return None

    passed = True
    for name, call in calls:
        result = probe(name, call)
        if result is None:
            passed = False
        elif name == "GetJob":
            actual = result.data.stack_id
            check(not stack_id or stack_id == actual, "Plan and stack do not match.")
            stack_id = actual

    check(stack_id, "Stack checks skipped. Set OCI_STACK_ID for GetStack and ListJobs.")
    check(stack_id.startswith("ocid1.ormstack.oc1.ap-mumbai-1."), "Check the Mumbai stack OCID.")
    stack = probe("GetStack", lambda: rm.get_stack(stack_id))
    jobs = probe("ListJobs", lambda: rm.list_jobs(stack_id=stack_id, limit=1))
    if jobs is None and os.environ.get("COMPARE_JOB_FILTERS") == "true":
        # A successful compartment lookup cannot replace the required stack check.
        probe("ListJobsByCompartment", lambda: rm.list_jobs(compartment_id=os.environ["OCI_TENANCY"], limit=1))
    check(passed and stack is not None and jobs is not None, "Read checks incomplete. No changes submitted.")
    print("Read permissions checked. Run the regular manual check to validate the plan.")

def main():
    config = {"user":os.environ["OCI_USER"], "tenancy":os.environ["OCI_TENANCY"],
              "region":REGION,"key_content":os.environ["OCI_KEY"],"fingerprint":os.environ["OCI_FINGERPRINT"]}
    policy = oci.retry.NoneRetryStrategy()
    event = os.environ["GITHUB_EVENT_NAME"]
    live = event == "schedule"
    plan_id = os.environ.get("OCI_PLAN_ID", "").strip()
    check(plan_id or event == "workflow_dispatch", "A reviewed Plan OCID is required.")
    for name in ("OCI_USER", "OCI_TENANCY", "OCI_KEY", "OCI_FINGERPRINT"):
        check(os.environ.get(name, "").strip(), "Missing environment secret " + name)
    try:
        compute = oci.core.ComputeClient(config, retry_strategy=policy)
        if event == "workflow_dispatch" and os.environ.get("DIAGNOSE") == "true":
            rm = oci.resource_manager.ResourceManagerClient(config, retry_strategy=policy)
            diagnose(rm, compute, plan_id, os.environ.get("OCI_STACK_ID", "").strip())
            return
        if not plan_id:
            rows(compute.list_instances, compartment_id=config["tenancy"], display_name=NAME)
            print("Credential check passed. Only ListInstances was tested. Add OCI_PLAN_ID and run again to check the plan.")
            return
        again = run(oci.resource_manager.ResourceManagerClient(config,retry_strategy=policy),
                    compute, plan_id, live)
    except oci.exceptions.ServiceError as err:
        # Raw SDK errors can contain resource IDs and request details.
        operation = OPERATIONS.get(err.operation_name, "unknown operation")
        raise SystemExit(f"Stopped. OCI HTTP {err.status} during {operation}. Check Jobs before retrying.") from None
    except Exception:
        raise SystemExit("Stopped. Verify credentials, plan format and OCI job status.") from None
    if again and live:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("again=yes",file=output)

if __name__ == "__main__":
    main()
