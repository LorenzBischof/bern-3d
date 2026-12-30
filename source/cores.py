"""Work on all cores that needs what is in memory."""
import multiprocessing
from concurrent.futures import ProcessPoolExecutor


def call(i):
    return call.function(i)


def side_by_side(function, count):
    """function(0), function(1)... in order, made on all cores. The processes are forks of this one as it is, so that the function
    can use what is in memory here."""
    call.function = function
    with ProcessPoolExecutor(mp_context=multiprocessing.get_context('fork')) as pool:
        yield from pool.map(call, range(count), chunksize=16)
