import concurrent.futures, threading, time, unittest
from pool import WarmPool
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
if __name__=="__main__": unittest.main()
