from collector.smart import parse_zpool_status, vdev_kind, is_role_container


COMPLEX_POOL = """
  pool: tank
 state: ONLINE
  scan: scrub repaired 0 in 12h3m with 0 errors on Sun Aug  3 12:00:00 2026
config:

\tNAME                                            STATE     READ WRITE CKSUM
\ttank                                            ONLINE       0     0     0
\t  mirror-0                                      ONLINE       0     0     0
\t    /dev/disk/by-id/ata-HDD_A-part1             ONLINE       0     0     0
\t    /dev/disk/by-id/ata-HDD_B-part1             ONLINE       0     0     0
\t  raidz2-1                                      ONLINE       0     0     0
\t    /dev/disk/by-id/ata-HDD_C-part1             ONLINE       0     0     0
\t    /dev/disk/by-id/ata-HDD_D-part1             ONLINE       0     0     0
\t    /dev/disk/by-id/ata-HDD_E-part1             ONLINE       0     0     0
\t  special-0                                     ONLINE       0     0     0
\t    /dev/disk/by-id/nvme-SSD_SP1-part1          ONLINE       0     0     0
\t    /dev/disk/by-id/nvme-SSD_SP2-part1          ONLINE       0     0     0
\t  logs                                          ONLINE       0     0     0
\t    mirror-2                                    ONLINE       0     0     0
\t      /dev/disk/by-id/nvme-SSD_SL1-part1        ONLINE       0     0     0
\t      /dev/disk/by-id/nvme-SSD_SL2-part1        ONLINE       0     0     0
\t  spares
\t    /dev/disk/by-id/ata-HDD_SPARE-part1         AVAIL
\tcache
\t    nvme9n1                                     ONLINE       0     0     0

errors: No known data errors
"""


def _role(member):
    mapping = parse_zpool_status(COMPLEX_POOL)
    return mapping.get(member) or {}


def test_role_containers_are_recognized():
    assert is_role_container("logs")
    assert is_role_container("spares")
    assert vdev_kind("logs") == "log"
    assert vdev_kind("spares") == "spare"
    assert vdev_kind("mirror-2") == "mirror"
    assert vdev_kind("raidz2-1") == "raidz2"
    assert vdev_kind("tank") is None


def test_slog_members_keep_log_role():
    # A mirrored slog sits under a bare `logs` header. Losing that header made these
    # disks look like data mirrors, or unassigned.
    for member in ("/dev/disk/by-id/nvme-SSD_SL1-part1", "/dev/disk/by-id/nvme-SSD_SL2-part1"):
        info = _role(member)
        assert info["group"] == "tank"
        assert info["vdev_type"] == "log"
        assert info["vdev_role"] == "log"
        assert info["vdev"] == "mirror-2"


def test_special_and_cache_roles():
    assert _role("/dev/disk/by-id/nvme-SSD_SP1-part1")["vdev_type"] == "special"
    assert _role("/dev/nvme9n1")["vdev_type"] == "cache"


def test_hot_spare_is_not_attached_to_a_data_vdev():
    info = _role("/dev/disk/by-id/ata-HDD_SPARE-part1")
    assert info["group"] == "tank"
    assert info["vdev_type"] == "spare"


def test_aux_vdevs_do_not_change_the_data_layout():
    # Only data vdevs count: 1 mirror + 1 raidz2 is nested, and slog/special/spare/cache
    # must not add to the layout string.
    info = _role("/dev/disk/by-id/ata-HDD_A-part1")
    assert info["group_type"] == "nested"
    assert info["group_layout"] == "mirror + raidz2"
    for member in ("/dev/disk/by-id/nvme-SSD_SL1-part1", "/dev/disk/by-id/ata-HDD_SPARE-part1"):
        assert parse_zpool_status(COMPLEX_POOL)[member]["group_layout"] == "mirror + raidz2"


def test_data_vdevs_keep_their_own_identity():
    mapping = parse_zpool_status(COMPLEX_POOL)
    assert mapping["/dev/disk/by-id/ata-HDD_A-part1"]["vdev"] == "mirror-0"
    assert mapping["/dev/disk/by-id/ata-HDD_A-part1"]["vdev_type"] == "mirror"
    assert mapping["/dev/disk/by-id/ata-HDD_C-part1"]["vdev"] == "raidz2-1"
    assert mapping["/dev/disk/by-id/ata-HDD_C-part1"]["vdev_type"] == "raidz2"


def test_topology_tree_keeps_role_containers():
    mapping = parse_zpool_status(COMPLEX_POOL)
    tree = mapping["/dev/disk/by-id/ata-HDD_A-part1"]["group_topology"]
    kinds = [child.get("type") for child in tree["children"]]
    assert "log" in kinds
    assert "spare" in kinds
    assert "cache" in kinds
