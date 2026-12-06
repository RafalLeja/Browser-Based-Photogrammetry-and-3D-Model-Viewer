from photogrammetry_lib.cameras import camera_groups


def test_frames_of_one_video_and_photos_of_one_phone_each_share_a_camera() -> None:
    photos = {
        **{f"jake-walk-{i:03}.jpg": (832, 464, None) for i in range(1, 4)},  # video frames: no EXIF
        **{f"whatsapp-{i}.jpg": (1536, 2048, None) for i in range(1, 3)},  # EXIF stripped
        "zoomed.jpg": (4032, 3024, 3100),
        "wide-1.jpg": (4032, 3024, 2900),
        "wide-2.jpg": (4032, 3024, 2900),
    }

    shared, alone = camera_groups(photos)

    assert sorted(shared) == [
        ["jake-walk-001.jpg", "jake-walk-002.jpg", "jake-walk-003.jpg"],
        ["whatsapp-1.jpg", "whatsapp-2.jpg"],
        ["wide-1.jpg", "wide-2.jpg"],
    ]
    assert alone == ["zoomed.jpg"]


def test_no_photos_give_no_groups() -> None:
    assert camera_groups({}) == ([], [])
