# SPDX-License-Identifier: Apache-2.0
import sqlite3
import unittest
from sync import SyncError, init, snapshot, sync


def row(n):
    return {"node_id": f"PR_{n}", "number": n, "html_url": f"https://github.com/example/widgets/pull/{n}",
            "title": f"Change {n}", "state": "open", "pull_request": {"url": "present"}}


class Board:
    origin = "http://127.0.0.1:3333"
    config = {"projectId":"private-project", "companyId":"private-company", "userId":"operator"}

    def __init__(self):
        self.issues = {}
        self.fail_after_create = False

    def call(self, path, method="GET", data=None):
        if path.startswith("projects/"):
            return {"id": self.config["projectId"], "companyId": self.config["companyId"]}
        if "?" in path:
            return [] if "offset=0" not in path else list(self.issues.values())
        if method=="POST":
            key = data["idempotencyKey"]
            if key not in self.issues:
                self.issues[key] = {**data, "companyId": self.config["companyId"], "id": key}
            if self.fail_after_create:
                self.fail_after_create=False
                raise SyncError("lost reply")
            return self.issues[key]
        item=self.issues[path.split("/")[-1]]
        if method=="PATCH":
            item.update(data)
        return item


class ReviewSync(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        init(self.db)
        self.board=Board()
        self.rows=[row(1)]
        self.detail={**row(1), "requested_reviewers": [], "requested_teams": []}

    def read(self, path, **args):
        if path=="user":
            return {"id": 123, "login": "operator"}
        if path=="search/issues":
            start=(args["page"]-1)*100
            return {"total_count":len(self.rows),"incomplete_results":False,"items":self.rows[start:start+100]}
        return self.detail

    def run_sync(self):
        return sync(self.db,self.board,self.read)

    def test_pagination(self):
        self.rows=[row(i+1) for i in range(105)]
        self.assertEqual(len(snapshot(self.read)),105)
        self.rows[-1]=self.rows[0]
        with self.assertRaises(SyncError):
            snapshot(self.read)
        with self.assertRaises(SyncError):
            snapshot(lambda *a,**k: {"total_count":1,"incomplete_results":True,"items":[]})

    def test_departure_then_rerequest(self):
        self.assertEqual(self.run_sync()["created"],1)
        self.assertEqual(self.run_sync()["unchanged"],1)
        self.rows=[]
        self.detail["requested_teams"]=[{"name":"team"}]
        self.assertEqual(self.run_sync()["retired"],0)
        self.assertEqual(next(iter(self.board.issues.values()))["status"],"in_review")
        self.detail["requested_teams"]=[]
        next(iter(self.board.issues.values()))["status"]="done"
        self.assertEqual(self.run_sync()["updated"],1)
        self.assertEqual(next(iter(self.board.issues.values()))["status"],"in_review")
        self.detail["state"]="closed"
        self.assertEqual(self.run_sync()["retired"],1)
        self.rows=[row(1)]
        self.assertEqual(self.run_sync()["updated"],1)
        self.assertEqual(len(self.board.issues),1)

    def test_ambiguous_write_recovered_with_same_identity(self):
        self.board.fail_after_create=True
        with self.assertRaises(SyncError):
            self.run_sync()
        self.assertEqual(self.run_sync()["created"],1)
        self.assertEqual(len(self.board.issues),1)

    def test_lost_create_followed_by_departure(self):
        self.board.fail_after_create=True
        with self.assertRaises(SyncError):
            self.run_sync()
        self.rows=[]
        self.detail["state"]="closed"
        self.assertEqual(self.run_sync()["retired"],1)
        self.assertEqual(next(iter(self.board.issues.values()))["status"],"done")

    def test_inaccessible_departure_blocks_all_new_writes(self):
        self.run_sync()
        self.rows=[row(2)]
        self.detail={}
        with self.assertRaises(SyncError):
            self.run_sync()
        self.assertEqual(len(self.board.issues),1)


if __name__=="__main__":
    unittest.main()
