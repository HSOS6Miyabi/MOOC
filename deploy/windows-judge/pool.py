"""Each lease owns one fresh VM until it is stopped and its private disk discarded."""
from collections import deque
import threading
import time

class WarmPool:
    def __init__(self, boot, retire, capacity, baseline=4, threshold=2, delay=3, queue_limit=32):
        if not 1 <= threshold <= baseline <= capacity: raise ValueError("invalid pool size")
        self.boot,self.retire,self.delay=boot,retire,delay
        self.baseline,self.threshold,self.capacity=baseline,threshold,capacity
        self.cv=threading.Condition()
        self.state=["cold"]*capacity
        self.guests=[None]*capacity
        self.retry_at=[0.]*capacity
        self.closed=False
        if not 1<=queue_limit<=128:raise ValueError('invalid wait queue bound')
        self.waiters=deque();self.queue_limit=queue_limit
        self.manager=threading.Thread(target=self._manage,daemon=True)
        self.manager.start()
    def _manage(self):
        with self.cv:
            while not self.closed:
                busy=self.state.count("busy")
                target=min(self.capacity,self.baseline+(busy if busy>=self.threshold else 0))
                active=sum(self.state.count(s) for s in ("warming","ready","busy","resetting"))
                now=time.monotonic()
                next_retry=None
                for i,s in enumerate(self.state):
                    if active>=target: break
                    if s!="cold": continue
                    retry_at=self.retry_at[i]
                    if retry_at>now:
                        next_retry=retry_at if next_retry is None else min(next_retry,retry_at)
                        continue
                    self.state[i]="warming"; active+=1
                    threading.Thread(target=self._boot,args=(i,),daemon=True).start()
                # Shrink only idle slots; do not interrupt any lease or a reset already in flight.
                surplus=sum(self.state.count(s) for s in ("warming","ready","busy"))-target
                for i in range(self.capacity-1,-1,-1):
                    if surplus<=0: break
                    if self.state[i]=="ready":
                        self.state[i]="resetting";surplus-=1
                        threading.Thread(target=self._shrink,args=(i,),daemon=True).start()
                # All state transitions by checkout, boot, retire and release notify
                # this condition. Only an eligible cold slot needs a timer.
                pending=active<target and next_retry is not None
                self.cv.wait(max(0.,next_retry-time.monotonic()) if pending else None)
    def _shrink(self,i):
        try: self.retire(self.guests[i])
        except Exception:
            with self.cv: self.state[i]="quarantined";self.cv.notify_all()
            return
        with self.cv: self.guests[i]=None;self.state[i]="cold";self.cv.notify_all()
    def _boot(self,i):
        try: g=self.boot(i)
        except Exception as exc:
            with self.cv:
                # A boot that cannot prove cleanup must permanently quarantine the slot.
                self.state[i]="quarantined" if isinstance(exc,UncleanGuest) else "cold"
                self.retry_at[i]=time.monotonic()+self.delay
                self.cv.notify_all()
            return
        with self.cv:
            self.guests[i]=g;self.state[i]="ready";self.cv.notify_all()
    def checkout(self,timeout):
        until=time.monotonic()+timeout
        ticket=object()
        with self.cv:
            if self.closed or len(self.waiters)>=self.queue_limit:raise TimeoutError("guest queue full")
            self.waiters.append(ticket)
            try:
                while self.waiters[0] is not ticket or "ready" not in self.state:
                    left=until-time.monotonic()
                    if self.closed or left<=0:raise TimeoutError("no idle guest")
                    self.cv.wait(left)
                i=self.state.index("ready");self.state[i]="busy"
                return i,self.guests[i]
            finally:
                self.waiters.remove(ticket);self.cv.notify_all()
    def release(self,i):
        with self.cv:
            if self.state[i]!="busy": raise RuntimeError("invalid lease")
            self.state[i]="resetting"; g=self.guests[i]; self.cv.notify_all()
        try: self.retire(g)
        except Exception:
            with self.cv: self.state[i]="quarantined";self.cv.notify_all()
            raise
        with self.cv:
            self.guests[i]=None; self.state[i]="cold";self.cv.notify_all()
    def snapshot(self):
        with self.cv:
            return {s:self.state.count(s) for s in ("cold","warming","ready","busy","resetting","quarantined")}

class UncleanGuest(RuntimeError):
    pass
