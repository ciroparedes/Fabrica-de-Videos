"""Hold the same stable flock used by the workflow while Node performs cleanup."""

import fcntl
import os
import pathlib
import sys


def resolve_admission_lock_path(projects_root, repo_root=None):
    resolved_projects = pathlib.Path(projects_root).resolve()
    resolved_repo = pathlib.Path(repo_root).resolve() if repo_root else pathlib.Path(__file__).resolve().parents[2]
    if resolved_projects == resolved_repo or resolved_repo in resolved_projects.parents:
        scope = resolved_repo
    else:
        scope = resolved_projects
    return scope / ".runtime" / "workflow-admission.lock"


def main(projects_root, repo_root=None):
    lock_path = resolve_admission_lock_path(projects_root, repo_root=repo_root)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock_file:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return os.EX_TEMPFAIL
        print("ready", flush=True)
        sys.stdin.buffer.read()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None))
