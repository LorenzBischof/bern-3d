"""Which squares are made besides the municipality's own (swissdata.py's municipality()). To add some, see "More
squares" in docs/updating-data.md: source/area_test.py says which layers in tiles/ are still to be made for them.

On its own as source/swissground.py makes only the squares whose data has changed, and which others there are
doesn't count. Nothing else belongs here."""

# blocks of squares (the first and the last) outside a municipality that are made with it, by its BFS number
BESIDE = {351: [((2598, 1195), (2601, 1196))]}   # the Gurten, the hill at Bern's southern edge
# as a layer notes in tiles/index.json which it was made for (write_index in swissdata.py)
MADE_FOR = ', '.join(f'{w}-{s} to {e}-{n}' for (w, s), (e, n) in BESIDE[351])
