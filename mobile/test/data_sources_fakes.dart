import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

const id1 = 'u_0123456789abcdef';
Map<String, Object?> meta(String name, {String id = id1}) => {
  'id': id,
  'name': name,
  'rowCount': 4,
  'bytes': 80,
  'sha256': 'x',
  'fields': [
    {'name': 'region', 'type': 'string'},
    {'name': 'units', 'type': 'integer'},
  ],
};

class NoBackend implements DevBackend {
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError();
}

class FakeSources implements DevSourceBackend {
  final calls = <String>[];
  Object? failure;
  Future<void>? gate;
  var list = <DataSourceInfo>[];
  Uint8List? lastBytes;
  String? lastName;
  SourceMapping? lastMapping;
  @override
  Future<List<DataSourceInfo>> listSources(DevCredentials c) async {
    calls.add('list');
    if (failure != null) throw failure!;
    return list;
  }

  @override
  Future<DataSourceInfo> uploadSource(DevCredentials c, String name, Uint8List bytes) async {
    calls.add('upload');
    if (gate != null) await gate;
    if (failure != null) throw failure!;
    lastBytes = bytes;
    lastName = name;
    return DataSourceInfo.parse(meta(name))!;
  }

  @override
  Future<void> deleteSource(DevCredentials c, String id) async {
    calls.add('delete');
    if (failure != null) throw failure!;
  }

  @override
  Future<String> createDashboard(DevCredentials c, String sourceId, SourceMapping mapping) async {
    calls.add('create');
    if (failure != null) throw failure!;
    lastMapping = mapping;
    return 'd_1';
  }
}

class FakePicker implements CsvPicker {
  PickedCsv? next;
  Object? failure;
  @override
  Future<PickedCsv?> pick() async {
    if (failure != null) throw failure!;
    return next;
  }
}

DevSessionController signedIn() {
  final s = DevSessionController(NoBackend());
  s.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'T', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true));
  return s;
}

class SlowPicker implements CsvPicker {
  SlowPicker(this.f);
  final Future<PickedCsv?> f;
  @override
  Future<PickedCsv?> pick() => f;
}
