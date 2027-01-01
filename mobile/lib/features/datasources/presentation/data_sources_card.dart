import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/data_sources_controller.dart';
import '../domain/data_source.dart';

/// The Account screen's data sources section. The whole card stays while [visible] says there is a signed-in person; loading, uploading, a refusal
/// or a momentary change in the backend session change what is INSIDE the card, never whether it is there.
class DataSourcesSection extends StatelessWidget {
  const DataSourcesSection({super.key, required this.listenable, required this.visible, required this.controller});
  final Listenable listenable;
  final bool Function() visible;
  final DataSourcesController controller;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: listenable,
    builder: (context, _) => visible()
        ? Padding(
            padding: const EdgeInsets.only(top: Space.m),
            child: DataSourcesCard(controller: controller),
          )
        : const SizedBox.shrink(),
  );
}

/// Upload CSV files to the backend and make dashboards from them. The file is sent as it is and is not kept on this phone; the backend checks
/// it, stores it, and computes every number a dashboard shows.
class DataSourcesCard extends StatefulWidget {
  const DataSourcesCard({super.key, required this.controller});
  final DataSourcesController controller;

  @override
  State<DataSourcesCard> createState() => _DataSourcesCardState();
}

class _DataSourcesCardState extends State<DataSourcesCard> {
  @override
  void initState() {
    super.initState();
    // load() notifies at once; doing that while this card is being built would mark its own parents dirty mid-build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) widget.controller.load();
    });
  }

  Future<void> _make(DataSourceInfo source) async {
    final mapping = await showDialog<SourceMapping>(
      context: context,
      builder: (_) => _MappingDialog(source: source),
    );
    if (mapping == null || !mounted) return;
    final ok = await widget.controller.createDashboard(source.id, mapping);
    if (ok && mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Dashboard created. Find it in your Library.')));
  }

  Future<void> _delete(DataSourceInfo source) async {
    final sure = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete data source?'),
        content: Text('"${source.name}" will be deleted from your Nexus backend. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(key: const Key('confirm-delete-source'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete')),
        ],
      ),
    );
    if (sure == true) await widget.controller.remove(source.id);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final c = widget.controller;
        return AppCard(
          key: const Key('data-sources-card'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const IconTile(Icons.table_chart_rounded),
                  const SizedBox(width: Space.m),
                  Expanded(child: Text('Your data sources', style: Theme.of(context).textTheme.titleMedium)),
                ],
              ),
              const SizedBox(height: Space.m),
              Text(
                'CSV files are sent to your Nexus backend, which checks and stores them. They are not kept on this phone.',
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
              ),
              const SizedBox(height: Space.m),
              FilledButton.tonalIcon(
                key: const Key('upload-csv'),
                onPressed: c.busy ? null : c.upload,
                icon: c.busy ? const InlineSpinner(size: 16) : const Icon(Icons.upload_file_rounded),
                label: Text(c.busy ? 'Working…' : 'Upload a CSV file'),
              ),
              if (c.message != null) ...[const SizedBox(height: Space.m), NoticeBar(key: const Key('sources-message'), icon: Icons.error_outline, tone: Tone.bad, text: c.message!)],
              if (c.status == SourcesStatus.offline) ...[const SizedBox(height: Space.m), TextButton(onPressed: c.load, child: const Text('Try again'))],
              if (c.status == SourcesStatus.loading)
                const Padding(
                  padding: EdgeInsets.only(top: Space.s),
                  child: LinearProgressIndicator(),
                ),
              if (c.sources.isNotEmpty)
                const Padding(
                  padding: EdgeInsets.only(top: Space.m),
                  child: Divider(),
                ),
              for (final s in c.sources)
                ListTile(
                  key: Key('source-${s.id}'),
                  contentPadding: EdgeInsets.zero,
                  leading: const IconTile(Icons.description_outlined, tone: Tone.neutral, size: 36),
                  title: Text(s.name, style: Theme.of(context).textTheme.titleSmall),
                  subtitle: Text('${s.rowCount} rows · ${s.fields.length} columns'),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(key: Key('make-${s.id}'), tooltip: 'Create dashboard', icon: const Icon(Icons.dashboard_customize_rounded), onPressed: c.busy ? null : () => _make(s)),
                      IconButton(
                        key: Key('delete-${s.id}'),
                        tooltip: 'Delete',
                        icon: Icon(Icons.delete_outline_rounded, color: Palette.of(context).bad),
                        onPressed: c.busy ? null : () => _delete(s),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _MappingDialog extends StatefulWidget {
  const _MappingDialog({required this.source});
  final DataSourceInfo source;

  @override
  State<_MappingDialog> createState() => _MappingDialogState();
}

class _MappingDialogState extends State<_MappingDialog> {
  late final TextEditingController _title = TextEditingController(text: '${widget.source.name} summary');
  late String? _dimension = _dimensions.isEmpty ? null : _dimensions.first.name;
  late String? _measure = _measures.isEmpty ? null : _measures.first.name;
  late String _aggregate = _measures.isEmpty ? 'count' : 'sum';
  String _chart = 'bar';

  List<SourceField> get _dimensions => [
    for (final f in widget.source.fields)
      if (!f.numeric) f,
  ];
  List<SourceField> get _measures => [
    for (final f in widget.source.fields)
      if (f.numeric) f,
  ];

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Widget _dropdown(String label, String? value, List<String> items, ValueChanged<String?> onChanged, Key key) => Padding(
    padding: const EdgeInsets.only(top: Space.m),
    child: DropdownButtonFormField<String>(
      key: key,
      initialValue: value,
      decoration: InputDecoration(labelText: label),
      items: [for (final i in items) DropdownMenuItem(value: i, child: Text(i))],
      onChanged: onChanged,
    ),
  );

  @override
  Widget build(BuildContext context) {
    final aggregates = _measures.isEmpty ? ['count'] : ['sum', 'avg', 'min', 'max', 'count'];
    final needsMeasure = _aggregate != 'count';
    final ready = _dimension != null && (!needsMeasure || _measure != null);
    return AlertDialog(
      title: const Text('Create a dashboard'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('mapping-title'),
              controller: _title,
              maxLength: 80,
              decoration: const InputDecoration(labelText: 'Title'),
            ),
            if (_dimensions.isEmpty)
              const Text('This file has no text or date column to group by.')
            else
              _dropdown('Group by', _dimension, [for (final f in _dimensions) f.name], (v) => setState(() => _dimension = v), const Key('mapping-dimension')),
            _dropdown('Calculate', _aggregate, aggregates, (v) => setState(() => _aggregate = v ?? 'count'), const Key('mapping-aggregate')),
            if (needsMeasure) _dropdown('Of column', _measure, [for (final f in _measures) f.name], (v) => setState(() => _measure = v), const Key('mapping-measure')),
            _dropdown('Chart', _chart, const ['bar', 'line', 'area', 'pie'], (v) => setState(() => _chart = v ?? 'bar'), const Key('mapping-chart')),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          key: const Key('mapping-create'),
          onPressed: ready
              ? () => Navigator.pop(context, SourceMapping(title: _title.text.trim(), dimension: _dimension!, measure: needsMeasure ? _measure : null, aggregate: _aggregate, chart: _chart))
              : null,
          child: const Text('Create'),
        ),
      ],
    );
  }
}
