import 'package:material_ui/material_ui.dart';

/// Shown instead of the app when the build's backend address is missing or invalid. Deliberately plain: it never shows demo data in its place.
class ConfigErrorApp extends StatelessWidget {
  const ConfigErrorApp({super.key, required this.message});
  final String message;

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    home: Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(Icons.settings_suggest_outlined, size: 40),
              const SizedBox(height: 16),
              const Text(
                'Nexus is not configured',
                key: Key('config-error-title'),
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              Text(message, key: const Key('config-error-message')),
              const SizedBox(height: 12),
              const Text('This is a build problem, not something you did. Please install an official Nexus build.'),
            ],
          ),
        ),
      ),
    ),
  );
}
