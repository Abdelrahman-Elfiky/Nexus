/// Replay protection for sealed messages (spec §6.1). Mirrors the TypeScript SealedReplayGuard.
const sealedMaxAgeSec = 7 * 24 * 3600;
const sealedMaxFutureSec = 300;

enum ReplayVerdict { ok, replay, tooOld, future }

class SealedReplayGuard {
  final int maxEntries;
  final int maxAgeSec;
  final Map<String, int> _seen = {};
  int _floor = 0;

  SealedReplayGuard({this.maxEntries = 100000, this.maxAgeSec = sealedMaxAgeSec});

  int get size => _seen.length;

  /// Call only after successful decryption.
  ReplayVerdict check(String senderId, String messageId, int ts, int now) {
    if (ts > now + sealedMaxFutureSec) return ReplayVerdict.future;
    if (ts < now - maxAgeSec || ts <= _floor) return ReplayVerdict.tooOld;
    final key = '$senderId|$messageId';
    if (_seen.containsKey(key)) return ReplayVerdict.replay;
    _seen[key] = ts;
    _prune(now);
    return ReplayVerdict.ok;
  }

  void _prune(int now) {
    if (_seen.length <= maxEntries) return;
    _seen.removeWhere((_, t) => t < now - maxAgeSec);
    while (_seen.length > maxEntries) {
      final oldest = _seen.entries.reduce((a, b) => a.value <= b.value ? a : b);
      _seen.remove(oldest.key);
      if (oldest.value > _floor) _floor = oldest.value;
    }
  }

  Map<String, Object> toJson() => {
        'floor': _floor,
        'entries': [for (final e in _seen.entries) [e.key, e.value]],
      };

  static SealedReplayGuard fromJson(Map<String, Object?> j, {int maxEntries = 100000}) {
    final g = SealedReplayGuard(maxEntries: maxEntries).._floor = j['floor'] as int;
    for (final e in (j['entries'] as List).cast<List<Object?>>()) {
      g._seen[e[0] as String] = e[1] as int;
    }
    return g;
  }
}
