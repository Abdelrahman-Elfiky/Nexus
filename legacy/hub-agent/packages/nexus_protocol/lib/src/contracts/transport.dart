/// Transport contract (architecture-v2 §8). Interface only; implementations come in phase P5.
library;

enum TransportKind { direct, relay }

enum TransportState { connecting, ready, closed }

/// Carries end-to-end protocol envelopes. Pairing, sessions and dashboards do not know which kind is in use.
abstract interface class Transport<E> {
  TransportKind get kind;
  TransportState get state;
  Future<void> connect();

  /// Returns "delivered", "queued" or "offline".
  Future<String> send(E envelope);
  Stream<E> get envelopes;
  Future<void> close();
}
