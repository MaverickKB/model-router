import asyncio

from anyio import CancelScope


async def durable(function, *args):
    """A cancelled caller cannot strand a SQLite commit half-observed."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    interrupted = False
    with CancelScope(shield=True):
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                interrupted = True
    value = task.result()
    if interrupted:
        raise asyncio.CancelledError
    return value
