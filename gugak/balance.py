"""Starting faders and stage positions, shared by the board and exports.

A seat is a property of the instrument, never its row number. An overdub
therefore does not move its neighbours. Positive pan is to the right.
"""

from dataclasses import replace

# Keep the low end near the centre. The two brightest percussion colours
# need much less level than a drum even at equal block energy.
DRUMS = {
    "janggu": (51, 13),
    "jwago": (46, -7),
    "jing": (22, 23),
    "kkwaenggwari": (16, -29),
    "kick": (33, 0),
    "snare": (31, 12),
    "swell": (22, 24),
    "crash": (16, -27),
    "timpani": (35, -10),
}
PAN = {
    "gayageum": -19,
    "gayageum25": 18,
    "geomungo": -12,
    "haegeum": 31,
    "ajaeng": 19,
    "daegeum": -32,
    "danso": 39,
    "piri": -21,
    "yanggeum": -41,
    "flute": -28,
    "harp": 32,
    "violin": -33,
    "viola": 19,
    "cello": 13,
}
ROLE = {
    "reply": (46, 27),
    "base": (63, -12),
    "held": (55, -29),
    "short": (47, 33),
    "share": (48, 23),
    "mirror": (34, -24),
    "take": (47, 24),
}
TRIM = {"haegeum": 0.97, "ajaeng": 0.68, "piri": 0.66, "danso": 0.95}


def seat_level(layer, blend):
    """Apply only to desks explicitly marked automatic, never infer from 55/0."""
    if not layer.auto_mix or not layer.gain or layer.role == "empty":
        return layer
    if layer.role == "lead":
        gain, pan = 96, 0
    elif not blend:
        gain, pan = 55, 0
    elif layer.patch in DRUMS:
        gain, pan = DRUMS[layer.patch]
    else:
        gain, pan = ROLE.get(layer.role, (42, 0))
        gain = round(gain * TRIM.get(layer.patch, 1.0))
        pan = PAN.get(layer.patch, pan)
    return replace(layer, gain=gain, pan=pan)
