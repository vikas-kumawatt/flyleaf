import unittest
from unittest.mock import Mock, patch
import io
from types import SimpleNamespace as NS
import datetime as dt
import json
import oci_capacity as f

def response(data):
    return f.oci.response.Response(200, {}, data, None)

class Test(unittest.TestCase):
    def setUp(self):
        self.jobs = []
        self.anchor = self.job("PLAN")
        self.anchor.id = "ocid1.ormjob.oc1.ap-mumbai-1.example"
        self.instances = []
        self.logs = [NS(message="Error: 500-InternalError, Out of host capacity.", level="ERROR"),
                     NS(message="LaunchInstance oci_core_instance", level="INFO")]
        self.vm = dict(display_name=f.NAME, shape="VM.Standard.A1.Flex", compartment_id="root",
                       shape_config=[dict(ocpus=2, memory_in_gbs=12)],
                       source_details=[dict(source_type="image",source_id="image",boot_volume_size_in_gbs="100")],
                       create_vnic_details=[dict(assign_public_ip="false",subnet_id="net")],
                       metadata=dict(ssh_authorized_keys="public"))
        self.change = dict(type="oci_core_instance",change=dict(actions=["create"],after=self.vm))
        self.fail = False
        self.throttle = False
        self.change_image = False
    def job(self, op, state="SUCCEEDED"):
        job = NS(operation=op, stack_id="stack", lifecycle_state=state, display_name=f.LABEL+op,
                 id=str(len(self.jobs)),time_created=f.NOW()-dt.timedelta(minutes=60-len(self.jobs)))
        self.jobs.append(job)
        return job
    def get_job(self, key):
        return response(next(j for j in self.jobs if j.id == key))
    def get_stack(self, key):
        return response(NS(display_name=f.NAME,compartment_id="root",lifecycle_state="ACTIVE"))
    def list_instances(self, **kwargs):
        return response(self.instances)
    def list_jobs(self, **kwargs):
        return response(self.jobs)
    def get_job_logs(self, **kwargs):
        return response(self.logs)
    def get_job_tf_plan(self, key, tf_plan_format):
        return response(NS(content=json.dumps(dict(configuration={"module":"mock"}, resource_changes=[self.change]))))
    def create_job(self, request, **kwargs):
        details = request.job_operation_details
        if self.throttle:
            raise f.oci.exceptions.ServiceError(429, "TooManyRequests", {}, "")
        if details.operation=="APPLY":
            self.assertEqual(details.execution_plan_job_id,self.jobs[-1].id)
            self.assertEqual(details.execution_plan_strategy,"FROM_PLAN_JOB_ID")
        elif self.change_image:
            self.vm['source_details'][0]['source_id']='changed'
        return response(self.job(details.operation, "FAILED" if self.fail else "SUCCEEDED"))
    def execute(self, live=True):
        with patch.dict(f.os.environ,OCI_TENANCY="root"),patch.object(f.time,"sleep"):
            return f.run(self,self,self.anchor.id,live)
    def test_check(self):
        self.execute(False)
        self.assertEqual(len(self.jobs),1)
    def test_no_plan_manual_only(self):
        env = dict(OCI_USER="user", OCI_TENANCY="root", OCI_KEY="test",
                   OCI_FINGERPRINT="test", OCI_PLAN_ID="", GITHUB_EVENT_NAME="workflow_dispatch")
        with patch.dict(f.os.environ, env), patch.object(f.oci.core, "ComputeClient", return_value=self), \
             patch.object(f.oci.resource_manager, "ResourceManagerClient") as rm, \
             patch.object(f, "rows", wraps=f.rows) as listing:
            f.main()
            f.os.environ["GITHUB_EVENT_NAME"] = "schedule"
            with self.assertRaises(SystemExit):
                f.main()
            listing.assert_called_once_with(self.list_instances, compartment_id="root", display_name=f.NAME)
            rm.assert_not_called()
    def test_service_error_shows_only_known_operation_and_status(self):
        env = dict(OCI_USER="user", OCI_TENANCY="root", OCI_KEY="test", OCI_FINGERPRINT="test",
                   OCI_PLAN_ID=self.anchor.id, GITHUB_EVENT_NAME="workflow_dispatch")
        for op, expected in [("get_job", "GetJob"), ("get_stack", "GetStack"),
                             ("get_job_tf_plan", "GetJobTfPlan"), ("private", "unknown operation")]:
            err = f.oci.exceptions.ServiceError(404, "private", {}, "private", operation_name=op,
                                                request_endpoint="private")
            with self.subTest(op=op), patch.dict(f.os.environ, env), \
                 patch.object(f.oci.core, "ComputeClient", return_value=self), \
                 patch.object(f.oci.resource_manager, "ResourceManagerClient", return_value=self), \
                 patch.object(self, "get_job", side_effect=err), self.assertRaises(SystemExit) as stopped:
                f.main()
            self.assertEqual(str(stopped.exception),
                             f"Stopped. OCI HTTP 404 during {expected}. Check Jobs before retrying.")

    def test_diagnostics_redact_failures_and_continue(self):
        rm, compute = Mock(), Mock()
        compute.list_instances.return_value = response([])
        rm.get_job.side_effect = f.oci.exceptions.ServiceError(404, "NotAuthorizedOrNotFound", {}, "private")
        rm.get_job_tf_plan.return_value = response(Mock())
        rm.get_job_logs.side_effect = f.oci.exceptions.ServiceError(403, "private", {}, "private")
        rm.get_stack.return_value = response(self.vm)
        rm.list_jobs.return_value = response([])
        with patch.dict(f.os.environ, OCI_TENANCY="root"), patch("sys.stdout", new_callable=io.StringIO) as log:
            with self.assertRaises(SystemExit):
                f.diagnose(rm, compute, self.anchor.id, "ocid1.ormstack.oc1.ap-mumbai-1.private")
        self.assertIn("GetJob HTTP 404 NotAuthorizedOrNotFound", log.getvalue())
        self.assertIn("ListJobs HTTP 200", log.getvalue())
        self.assertNotIn("private", log.getvalue())
        self.assertNotIn("ocid1", log.getvalue())
        rm.get_job_tf_plan.return_value.data.close.assert_called_once()
        rm.create_job.assert_not_called()

    def test_diagnostics_use_returned_stack_or_stop_on_mismatch(self):
        rm, compute = Mock(), Mock()
        sid = "ocid1.ormstack.oc1.ap-mumbai-1.example"
        rm.get_job.return_value = response(NS(stack_id=sid))
        with patch.dict(f.os.environ, OCI_TENANCY="root"), patch("sys.stdout", new_callable=io.StringIO):
            f.diagnose(rm, compute, self.anchor.id, "")
            with self.assertRaises(SystemExit):
                f.diagnose(rm, compute, self.anchor.id, sid + "other")
        rm.get_stack.assert_called_once_with(sid)
        rm.list_jobs.assert_called_once_with(stack_id=sid, limit=1)
        rm.create_job.assert_not_called()

    def test_compartment_comparison_is_optional_and_cannot_pass_stack_check(self):
        sid = "ocid1.ormstack.oc1.ap-mumbai-1.example"
        for flag in ("false", "true"):
            rm, compute = Mock(), Mock()
            rm.get_job.return_value = response(NS(stack_id=sid))
            rm.list_jobs.side_effect = [f.oci.exceptions.ServiceError(404, "NotFound", {}, "private"),
                                        response(["private"])]
            with patch.dict(f.os.environ, OCI_TENANCY="root", COMPARE_JOB_FILTERS=flag), \
                 patch("sys.stdout", new_callable=io.StringIO) as log, self.assertRaises(SystemExit):
                f.diagnose(rm, compute, self.anchor.id, sid)
            self.assertNotIn("private", log.getvalue())
            if flag == "true":
                rm.list_jobs.assert_called_with(compartment_id="root", limit=1)
                self.assertIn("ListJobsByCompartment HTTP 200", log.getvalue())
            else:
                rm.list_jobs.assert_called_once_with(stack_id=sid, limit=1)
            rm.create_job.assert_not_called()

    def test_diagnostics_stop_on_throttle(self):
        rm, compute = Mock(), Mock()
        compute.list_instances.side_effect = f.oci.exceptions.ServiceError(429, "TooManyRequests", {}, "")
        with patch.dict(f.os.environ, OCI_TENANCY="root"), self.assertRaises(f.oci.exceptions.ServiceError):
            f.diagnose(rm, compute, self.anchor.id, "")
        self.assertEqual(rm.mock_calls, [])

    def test_manual_diagnostics_do_not_run_provisioning(self):
        env = dict(OCI_USER="user", OCI_TENANCY="root", OCI_KEY="test", OCI_FINGERPRINT="test",
                   OCI_PLAN_ID=self.anchor.id, GITHUB_EVENT_NAME="workflow_dispatch", DIAGNOSE="true")
        with patch.dict(f.os.environ, env), patch.object(f.oci.core, "ComputeClient"), \
             patch.object(f.oci.resource_manager, "ResourceManagerClient"), \
             patch.object(f, "diagnose") as diag, patch.object(f, "run") as run:
            f.main()
            diag.assert_called_once()
            run.assert_not_called()

    def test_launch(self):
        self.assertFalse(self.execute())
        self.assertEqual(len(self.jobs),2)
    def test_no_retry_success(self):
        self.job("APPLY")
        with self.assertRaises(SystemExit):self.execute()
    def test_instance(self):
        self.instances=[NS(lifecycle_state="PROVISIONING")]
        self.assertFalse(self.execute())
        self.assertEqual(len(self.jobs),1)
    def test_capacity(self):
        self.fail=True
        self.assertTrue(self.execute())
        self.fail=False
        self.assertFalse(self.execute())
        self.assertEqual([j.operation for j in self.jobs],["PLAN","APPLY","PLAN","APPLY"])
    def test_error(self):
        self.logs.append(NS(level="ERROR",message="bad auth"))
        self.fail=True
        with self.assertRaises(SystemExit):self.execute()
    def test_changed(self):
        self.job("APPLY","FAILED")
        self.change_image=True
        with self.assertRaises(SystemExit):self.execute()
    def test_invalid(self):
        self.vm['shape_config'][0]['ocpus']=4
        with self.assertRaises(SystemExit):self.execute()
    def test_delete(self):
        self.change['change']['actions']=['delete','create']
        with self.assertRaises(SystemExit):self.execute()
    def test_busy(self):
        self.job("APPLY","IN_PROGRESS")
        with self.assertRaises(SystemExit):self.execute()
    def test_expired(self):
        self.anchor.time_created-=dt.timedelta(hours=7)
        with self.assertRaises(SystemExit):self.execute()
    def test_limit(self):
        for i in range(12):self.job("APPLY","FAILED")
        with self.assertRaises(SystemExit):self.execute()
    def test_throttle(self):
        self.throttle=True
        with self.assertRaises(f.oci.exceptions.ServiceError):self.execute()
        self.assertEqual(len(self.jobs),1)

if __name__ == "__main__":
    unittest.main()
