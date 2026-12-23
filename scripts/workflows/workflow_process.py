"""Run workflow-owned subprocesses in individual process groups."""

import asyncio
import os
import signal


def _signal_group(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        return False
    return True


async def _finish_cleanup(task):
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            # Repeated cancellation cannot interrupt cleanup of owned children.
            continue
    return task.result()


async def spawn_process(*args, **kwargs):
    pending = asyncio.ensure_future(asyncio.create_subprocess_exec(*args, start_new_session=True, **kwargs))
    try:
        process = await asyncio.shield(pending)
    except asyncio.CancelledError:
        process = await _finish_cleanup(pending)
        await stop_process_group(process, process.pid)
        raise
    # start_new_session makes this child the leader even if it exits before cleanup.
    return process, process.pid


async def stop_process_group(process, pgid, *, grace=5):
    if not isinstance(pgid, int) or pgid <= 0:
        return
    cleanup = asyncio.ensure_future(_stop_process_group(process, pgid, grace))
    try:
        await asyncio.shield(cleanup)
    except asyncio.CancelledError:
        await _finish_cleanup(cleanup)
        raise


async def _stop_process_group(process, pgid, grace):
    if process.stdin is not None and not process.stdin.is_closing():
        process.stdin.close()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + grace
    try:
        try:
            sent = _signal_group(pgid, signal.SIGTERM)
        except PermissionError:
            # The app server can exit before TERM. Only accept a confirmed
            # disappearance of that group, never a live or inaccessible one.
            remaining = deadline - loop.time()
            if process.returncode is None or remaining <= 0:
                raise
            await asyncio.sleep(min(0.05, remaining))
            if _signal_group(pgid, 0):
                raise
            return
        if sent:
            while True:
                try:
                    if not _signal_group(pgid, 0):
                        break
                except PermissionError:
                    # macOS can deny a probe while the group disappears after TERM.
                    # Retry only the probe within the original cleanup deadline.
                    remaining = deadline - loop.time()
                    if remaining <= 0:
                        raise
                    await asyncio.sleep(min(0.05, remaining))
                    continue
                remaining = deadline - loop.time()
                if remaining <= 0:
                    _signal_group(pgid, signal.SIGKILL)
                    break
                await asyncio.sleep(min(0.05, remaining))
    finally:
        # asyncio exposes no public close method for the read pipe transports.
        # Close them after signalling the group so a descendant cannot hold a reader open.
        transport = getattr(process, "_transport", None)
        if transport is not None:
            transport.close()
        await asyncio.wait_for(process.wait(), timeout=2)


async def communicate_process(process, pgid, input_bytes=None):
    try:
        if input_bytes is not None:
            return await process.communicate(input=input_bytes)
        return await process.communicate()
    except asyncio.CancelledError:
        await stop_process_group(process, pgid)
        raise
