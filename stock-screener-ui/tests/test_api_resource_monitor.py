"""resource_sample: the /proc read behind the API resource monitor."""

from api_server_fastapi import resource_sample
import pytest

pytestmark = pytest.mark.unit


def test_reads_rss_threads_and_fds(tmp_path):
    status = tmp_path / "status"
    status.write_text(
        "Name:\tpython\nVmRSS:\t  512000 kB\nThreads:\t12\n"
    )
    fd_dir = tmp_path / "fd"
    fd_dir.mkdir()
    (fd_dir / "0").write_text("")

    assert resource_sample(str(status), str(fd_dir)) == {
        "rss_mb": 500.0,
        "threads": 12,
        "fds": 1,
    }


def test_missing_proc_entries_report_zero(tmp_path):
    assert resource_sample(str(tmp_path / "nope"), str(tmp_path / "nofd")) == {
        "rss_mb": 0.0,
        "threads": 0,
        "fds": 0,
    }
