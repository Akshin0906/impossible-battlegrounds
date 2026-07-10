from math import floor


SLOT_SPACING_METERS = 1.4


def cover_capacity(kind: str, size_x: float, size_z: float) -> int:
    if kind in {"tree", "building"}:
        return 1
    maximum = 8 if kind == "wall" else 4
    average_horizontal_span = (abs(size_x) + abs(size_z)) / 2
    return max(1, min(maximum, floor(average_horizontal_span / SLOT_SPACING_METERS)))


def main() -> None:
    cases = {
        "forest tree": ("tree", 3.4, 3.4, 1),
        "open-field rock": ("rock", 2.5, 2.2, 1),
        "regular boulder": ("rock", 3.8, 3.8, 2),
        "largest rocky-hills boulder": ("rock", 5.8, 5.8, 4),
        "building corner": ("building", 42, 36, 1),
    }
    for label, (kind, size_x, size_z, expected) in cases.items():
        actual = cover_capacity(kind, size_x, size_z)
        assert actual == expected, f"{label}: expected {expected}, got {actual}"
        print(f"{label}: {actual} cover slot(s)")


if __name__ == "__main__":
    main()
