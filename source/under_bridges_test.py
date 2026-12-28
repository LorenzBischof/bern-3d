import unittest

import numpy as np
import shapely

from under_bridges import fill

# a railway going north through a cut 6 m deep, under a bridge 20 m wide from bank to bank, on 1 m cells
SIZE = 60
CENTRES = np.stack(np.meshgrid(np.arange(SIZE) + 0.5, np.arange(SIZE) + 0.5), -1)
EAST, NORTH = CENTRES[..., 0], CENTRES[..., 1]
RAILWAY = shapely.box(20, 0, 40, SIZE)
BRIDGE = shapely.box(20, 20, 40, 40)
CUT = np.where((EAST > 20) & (EAST < 40), 100.0, 106.0)
HIDDEN = shapely.contains_xy(BRIDGE, EAST, NORTH)
DECK = np.where(HIDDEN, 106.2, np.nan)


def filled(z, seen=~HIDDEN, deck=DECK, tunnels=()):
    return fill(z, seen, deck, CENTRES, {'Bahn': RAILWAY}, [BRIDGE], list(tunnels))


class UnderBridges(unittest.TestCase):
    def setUp(self):
        self.bank = np.where(HIDDEN & (EAST > 28), 105.0, CUT)

    def test_a_bank_on_the_tracks_goes(self):
        z, made = filled(self.bank)
        self.assertTrue(np.allclose(z, CUT))
        self.assertTrue(made.any() and not made[~HIDDEN].any())

    def test_what_is_right_stays(self):
        trough = np.where(HIDDEN & (EAST > 28) & (EAST < 32), 97.0, CUT)
        z, made = filled(trough)
        self.assertTrue(np.array_equal(z, trough))
        self.assertFalse(made.any())

    def test_the_street_on_an_underpass_stays(self):
        z, _ = filled(self.bank, tunnels=[BRIDGE])
        self.assertTrue(np.array_equal(z, self.bank))

    def test_not_without_the_decks_height(self):
        z, _ = filled(self.bank, deck=np.full(CUT.shape, np.nan))
        self.assertTrue(np.array_equal(z, self.bank))

    def test_what_leads_onto_the_bridge_does_not_count(self):
        # the same cover on the banks beside the bridge, as high as its deck
        z, _ = fill(self.bank, ~HIDDEN, DECK, CENTRES, {'Bahn': shapely.box(0, 0, SIZE, SIZE)}, [BRIDGE], [])
        self.assertTrue((z[HIDDEN] < 100.5).mean() > 0.9)

    def test_a_smaller_bridge_inside_does_not_keep_the_bank(self):
        z, _ = fill(self.bank, ~HIDDEN, DECK, CENTRES, {'Bahn': RAILWAY}, [shapely.box(24, 25, 36, 35), BRIDGE], [])
        self.assertTrue(np.allclose(z, CUT))


if __name__ == '__main__':
    unittest.main()
