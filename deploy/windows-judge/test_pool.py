import concurrent.futures, queue, threading, time, unittest
from types import SimpleNamespace
from unittest.mock import patch
from pool import UncleanGuest, WarmPool
class PoolTests(unittest.TestCase):
    def wait_for(self,f):
        end=time.monotonic()+4
        while time.monotonic()<end:
            if f(): return
            time.sleep(.01)
        self.fail("timed out")
    def test_baseline_scale_reset_burst(self):
        counter=iter(range(1000)); used=[]; disposed=[]; guard=threading.Lock()
        def retire(g):
            time.sleep(.01)
            with guard: disposed.append(g)
        p=WarmPool(lambda i: next(counter),retire,6)
        self.wait_for(lambda:p.snapshot()["ready"]==4)
        a,ga=p.checkout(1); b,gb=p.checkout(1)
        self.wait_for(lambda:p.snapshot()["ready"]==4)
        self.assertEqual(p.snapshot()["busy"],2)
        p.release(a);p.release(b)
        def job(i):
            n,g=p.checkout(3)
            try:
                with guard: used.append(g)
                time.sleep(.015)
                if i%3==0: raise TimeoutError()
            except TimeoutError: pass
            finally: p.release(n)
        with concurrent.futures.ThreadPoolExecutor(30) as ex:list(ex.map(job,range(30)))
        self.wait_for(lambda:p.snapshot()["ready"]==4 and p.snapshot()["cold"]==2)
        self.assertEqual(len(set(used)),30)
        self.assertTrue(set(used).issubset(disposed))
    def test_failed_reset_quarantines(self):
        def bad(g): raise OSError("disk not disposable")
        p=WarmPool(lambda _:object(),bad,1,1,1)
        i,g=p.checkout(2)
        with self.assertRaises(OSError):p.release(i)
        self.assertEqual(p.snapshot()["quarantined"],1)
        with self.assertRaises(TimeoutError):p.checkout(.01)
    def observed_pool(self, boot, **kwargs):
        waits=queue.Queue()
        class ObservedCondition(threading.Condition):
            def wait(self,timeout=None):
                waits.put(timeout)
                return super().wait(timeout)
        threads=SimpleNamespace(Condition=ObservedCondition,Thread=threading.Thread)
        with patch("pool.threading",threads):
            pool=WarmPool(boot,lambda guest:None,1,1,1,**kwargs)
        def stop():
            with pool.cv:
                pool.closed=True
                pool.cv.notify_all()
            pool.manager.join(2)
            self.assertFalse(pool.manager.is_alive())
        self.addCleanup(stop)
        return pool,waits

    def test_idle_ready_waits_for_a_state_notification(self):
        pool,waits=self.observed_pool(lambda index:object())
        self.assertIsNone(waits.get(timeout=2))  # warming
        self.wait_for(lambda:pool.snapshot()["ready"]==1)
        self.assertIsNone(waits.get(timeout=2))  # idle and at target

    def test_only_an_eligible_cold_slot_arms_a_real_retry_deadline(self):
        attempts=[]
        def boot(index):
            attempts.append(index)
            if len(attempts)==1:raise OSError("synthetic temporary boot failure")
            return object()
        pool,waits=self.observed_pool(boot,delay=.75)
        self.assertIsNone(waits.get(timeout=2))
        until=waits.get(timeout=2)
        self.assertGreater(until,0)
        self.assertLessEqual(until,.75)
        self.wait_for(lambda:pool.snapshot()["ready"]==1)
        self.assertEqual(attempts,[0,0])

    def test_quarantined_boot_does_not_arm_a_retry(self):
        def bad(index):
            raise UncleanGuest("synthetic unproved retirement")
        pool,waits=self.observed_pool(bad,delay=.05)
        self.assertIsNone(waits.get(timeout=2))
        self.wait_for(lambda:pool.snapshot()["quarantined"]==1)
        self.assertIsNone(waits.get(timeout=2))

if __name__=="__main__": unittest.main()
