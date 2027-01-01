/// Value formatting. No locale package yet: grouping uses commas.
library;

import '../model/dashboard.dart';

String _grouped(String digits) => digits.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');

String formatNumber(num value, [ValueFormat format = ValueFormat.number]) {
  if (!value.isFinite) return '–';
  if (format == ValueFormat.percent) return '${formatNumber(value)}%';
  var text = value.abs().toStringAsFixed(format == ValueFormat.integer || value == value.roundToDouble() ? 0 : 2);
  if (text.contains('.')) text = text.replaceFirst(RegExp(r'\.?0+$'), '');
  final parts = text.split('.');
  final sign = value < 0 && text != '0' ? '-' : '';
  return '$sign${_grouped(parts[0])}${parts.length > 1 ? '.${parts[1]}' : ''}';
}

/// Short form for axis labels.
String compactNumber(num value) {
  final a = value.abs();
  if (a >= 1000000) return '${formatNumber(double.parse((value / 1000000).toStringAsFixed(1)))}M';
  if (a >= 1000) return '${formatNumber(double.parse((value / 1000).toStringAsFixed(1)))}k';
  return formatNumber(value);
}

final _isoMidnight = RegExp(r'^(\d{4}-\d\d-\d\d)T00:00:00(\.000)?Z$');

String formatValue(Object? value) {
  if (value == null) return '–';
  if (value is num) return formatNumber(value);
  final text = '$value';
  return _isoMidnight.firstMatch(text)?.group(1) ?? text;
}
