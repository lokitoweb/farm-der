import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dermofarm_app/ui/comunes.dart';

void main() {
  testWidgets('La marca muestra el nombre configurado (por defecto Dermofarm)', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: Center(child: Marca())),
      ),
    );

    expect(find.text('DERMOFARM'), findsOneWidget);
  });
}
