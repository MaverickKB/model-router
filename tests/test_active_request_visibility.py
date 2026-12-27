import time

from gateway.store import Store


def test_busy_history_keeps_old_active_requests_until_they_finish(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    old = {"id": "slow", "ts": now - 300, "status": "running"}
    store.event(old)
    for number in range(101):
        store.event(
            {"id": str(number), "ts": now - 200 + number, "status": "completed"}
        )
    store.event({"id": "new", "ts": now, "status": "waiting"})

    recent = store.events()
    assert len(recent) == 101
    assert recent[0]["id"] == "new"
    assert recent[-1] == old
    assert recent[-2]["id"] == "2"

    old["status"] = "completed"
    store.event(old)
    recent = store.events()
    assert len(recent) == 100
    assert recent[-1]["id"] == "2"


def test_extra_active_rows_follow_the_same_privacy_filter(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    store.event({"id": "private", "ts": now - 3, "status": "running"})
    store.event({"id": "visible", "ts": now - 2, "status": "recovering"})
    store.event({"id": "recent", "ts": now, "status": "completed"})
    store.private_event_filter = lambda event: event["id"] == "private"

    assert [row["id"] for row in store.events(limit=1)] == ["recent", "visible"]


def test_restart_interrupts_each_active_status_and_leaves_finished_rows_alone(tmp_path):
    store = Store(str(tmp_path))
    start = time.time() - 10
    active = ("routing", "waiting", "running", "recovering")
    for status in active:
        store.event({"id": status, "status": status, "ts": start})
    completed = {"id": "done", "ts": start, "status": "completed", "elapsed_ms": 19}
    store.event(completed)
    store.db.close()

    restarted = Store(str(tmp_path))
    restarted.interrupt_unfinished()
    events = restarted.events()
    assert len(events) == 5
    assert completed in events
    for event in events:
        if event["id"] in active:
            assert event["status"] == "interrupted"
            assert event["elapsed_ms"] >= 10000


def test_live_history_requires_ownership_instead_of_an_age_cutoff(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    for status in ("running", "waiting", "routing", "recovering"):
        store.begin_event({"id": status, "ts": now - 8 * 86400, "status": status})
        store.event({"id": "lost-" + status, "ts": now, "status": status})
    rows = {row["id"]: row for row in store.live_history()}
    for status in ("running", "waiting", "routing", "recovering"):
        assert rows[status]["status"] == status
        missing = rows["lost-" + status]
        assert missing["status"] == "orphaned"
        assert missing["previous_status"] == status
        assert missing["orphaned_at"] >= now
        assert "elapsed_ms" not in missing
    store.end_event("recovering")
    ended = next(row for row in store.events(limit=1) if row["id"] == "recovering")
    assert ended["status"] == "orphaned"
    store.event({"id": "waiting", "ts": now, "status": "completed"})
    store.end_event("waiting")
    assert "waiting" not in store.live_ids
    rows = {row["id"]: row for row in store.live_history()}
    assert rows["waiting"]["status"] == "completed"
