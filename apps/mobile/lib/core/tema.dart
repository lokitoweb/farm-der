import 'package:flutter/material.dart';
import 'tokens.dart';

/// Tema de Dermofarm: los colores vienen de packages/tokens, la misma fuente que la web.
ThemeData construirTema() {
  const base = ColorScheme.light(
    primary: DmColors.ink800,
    onPrimary: DmColors.cream50,
    secondary: DmColors.honey500,
    onSecondary: DmColors.cream50,
    surface: DmColors.surfaceCard,
    onSurface: DmColors.textPrimary,
    error: DmColors.stateDanger,
    onError: Colors.white,
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: base,
    scaffoldBackgroundColor: DmColors.surfacePage,
    fontFamily: 'Inter',
    appBarTheme: const AppBarTheme(
      backgroundColor: DmColors.surfacePage,
      foregroundColor: DmColors.ink800,
      elevation: 0,
      centerTitle: false,
      titleTextStyle: TextStyle(
        fontFamily: 'Fraunces',
        fontSize: 22,
        fontWeight: FontWeight.w600,
        color: DmColors.ink900,
      ),
    ),
    cardTheme: CardThemeData(
      color: DmColors.surfaceCard,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: const BorderSide(color: DmColors.borderSubtle),
      ),
      margin: EdgeInsets.zero,
    ),
    // Misma curvatura que botones y campos (12): sobria, no "burbuja".
    // Diálogos: márgenes amplios, título sobrio y pie con los dos botones a lo ancho (AccionesDialogo).
    dialogTheme: DialogThemeData(
      backgroundColor: DmColors.surfaceCard,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      titleTextStyle: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: DmColors.textPrimary),
      actionsPadding: const EdgeInsets.fromLTRB(24, 8, 24, 20),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: DmColors.surfaceCard,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: const BorderSide(color: DmColors.borderDefault),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: const BorderSide(color: DmColors.borderDefault),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: const BorderSide(color: DmColors.sand500, width: 1.6),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: DmColors.ink800,
        foregroundColor: DmColors.cream50,
        minimumSize: const Size.fromHeight(48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
      ),
    ),
    // Mismo alto y esquina que el botón principal: «Cancelar» y «Repetir» se ven como pareja.
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: DmColors.ink800,
        minimumSize: const Size.fromHeight(48),
        side: const BorderSide(color: DmColors.borderStrong),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
      ),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: DmColors.surfaceCard,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(12))),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: DmColors.surfaceCard,
      side: const BorderSide(color: DmColors.borderDefault),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      labelStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: DmColors.ink800),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: DmColors.surfaceRaised,
      indicatorColor: DmColors.cream300,
      labelTextStyle: WidgetStateProperty.resolveWith(
        (estados) => TextStyle(
          fontSize: 11,
          fontWeight: estados.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
          color: estados.contains(WidgetState.selected) ? DmColors.ink800 : DmColors.textMuted,
        ),
      ),
    ),
    dividerTheme: const DividerThemeData(color: DmColors.borderSubtle, thickness: 1, space: 1),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: DmColors.ink900,
      contentTextStyle: const TextStyle(fontFamily: 'Inter', color: DmColors.cream50, fontSize: 13.5, height: 1.35),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      insetPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      elevation: 6,
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: DmColors.surfaceCard,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
    ),
  );
}

/// Estilo de los títulos editoriales (serif, como el wordmark de la tarjeta).
const estiloDisplay = TextStyle(
  fontFamily: 'Fraunces',
  fontWeight: FontWeight.w600,
  color: DmColors.ink900,
  letterSpacing: -0.4,
);
