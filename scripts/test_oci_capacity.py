import unittest
from unittest.mock import patch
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
