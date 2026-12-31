package uy.timbre.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import uy.timbre.R
import uy.timbre.data.userMessage

private val Light = lightColorScheme(
    primary = Color(0xFF1B6B5A), onPrimary = Color.White,
    primaryContainer = Color(0xFFCDEBE1), onPrimaryContainer = Color(0xFF00201A),
    secondary = Color(0xFF8A5A12), onSecondary = Color.White,
    secondaryContainer = Color(0xFFFBE3BD), onSecondaryContainer = Color(0xFF2C1A00),
    background = Color(0xFFFBFAF6), surface = Color(0xFFFBFAF6),
    surfaceContainer = Color(0xFFF0EFE9), surfaceContainerHigh = Color(0xFFEAE9E3), surfaceContainerLow = Color(0xFFF5F4EF),
    surfaceContainerHighest = Color(0xFFE4E3DD), surfaceVariant = Color(0xFFE4E3DD), onSurfaceVariant = Color(0xFF454844),
    outline = Color(0xFF757874), outlineVariant = Color(0xFFD5D5CE),
)
private val Dark = darkColorScheme(
    primary = Color(0xFF8AD6C0), onPrimary = Color(0xFF00382D),
    primaryContainer = Color(0xFF0B5142), onPrimaryContainer = Color(0xFFCDEBE1),
    secondary = Color(0xFFF0BE73), onSecondary = Color(0xFF452B00),
    secondaryContainer = Color(0xFF623F05), onSecondaryContainer = Color(0xFFFBE3BD),
    background = Color(0xFF121513), surface = Color(0xFF121513),
    surfaceContainer = Color(0xFF1D211F), surfaceContainerHigh = Color(0xFF282C2A), surfaceContainerLow = Color(0xFF191D1B),
    surfaceContainerHighest = Color(0xFF333735), surfaceVariant = Color(0xFF333735), onSurfaceVariant = Color(0xFFC3C8C3),
    outline = Color(0xFF8D928D), outlineVariant = Color(0xFF434844),
)

val LocalMessages = staticCompositionLocalOf<SnackbarHostState> { error("Falta TimbreTheme") }

@Composable
fun TimbreTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val messages = remember { SnackbarHostState() }
    MaterialTheme(if (dark) Dark else Light) {
        androidx.compose.runtime.CompositionLocalProvider(LocalMessages provides messages, content = content)
    }
}

/** Ejecuta un pedido a la vez y muestra el error si falla. */
class Runner(private val launch: (suspend () -> Unit) -> Unit) {
    var busy by mutableStateOf(false)
        internal set

    operator fun invoke(block: suspend () -> Unit) {
        if (!busy) launch(block)
    }
}

@Composable
fun rememberRunner(): Runner {
    val scope = rememberCoroutineScope()
    val messages = LocalMessages.current
    return remember {
        lateinit var runner: Runner
        runner = Runner { block ->
            runner.busy = true
            scope.launch {
                val error = try {
                    block()
                    null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    e.userMessage()
                } finally {
                    runner.busy = false
                }
                if (error != null) messages.showSnackbar(error)
            }
        }
        runner
    }
}

@Composable
fun Symbol(@DrawableRes id: Int, label: String?, modifier: Modifier = Modifier, tint: Color = androidx.compose.material3.LocalContentColor.current) =
    Icon(painterResource(id), label, modifier, tint)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Page(title: String, onBack: (() -> Unit)? = null, scroll: Boolean = true, bottom: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    Scaffold(
        Modifier.imePadding(), // si no, el teclado tapa los avisos y los botones de abajo
        topBar = {
            TopAppBar(
                title = { Text(title, Modifier.semantics { heading() }) },
                navigationIcon = { if (onBack != null) IconButton(onBack) { Symbol(R.drawable.ic_back, "Volver") } },
            )
        },
        bottomBar = bottom,
        snackbarHost = { SnackbarHost(LocalMessages.current) },
    ) { padding ->
        val base = Modifier.padding(padding).fillMaxSize()
        Column((if (scroll) base.verticalScroll(rememberScrollState()) else base).padding(bottom = 16.dp), content = content)
    }
}

@Composable
fun Section(title: String) = Text(
    title, Modifier.padding(start = 20.dp, end = 20.dp, top = 24.dp, bottom = 4.dp).semantics { heading() },
    style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
)

@Composable
fun Note(text: String) = Text(
    text, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
)

@Composable
fun Line(title: String, detail: String? = null, onClick: (() -> Unit)? = null, trailing: @Composable (() -> Unit)? = null) = Row(
    (if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 20.dp, vertical = 10.dp),
    horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f)) {
        Text(title, style = MaterialTheme.typography.bodyLarge)
        if (!detail.isNullOrEmpty()) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    trailing?.invoke()
}

/** Deslizador que muestra siempre [value]: quien lo usa guarda el valor nuevo en [onChange]. */
@Composable
fun ValueSlider(
    value: Float, onChange: (Float) -> Unit, modifier: Modifier = Modifier,
    range: ClosedFloatingPointRange<Float>, enabled: Boolean = true, onFinished: (() -> Unit)? = null,
) {
    val state = remember(range) { SliderState(value, trackRange = range) }
    state.value = value
    Slider(state, onChange, modifier, enabled, onValueChangeFinished = onFinished)
}

@Composable
fun SwitchLine(title: String, detail: String? = null, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) = Row(
    Modifier.toggleable(checked, enabled = enabled, role = Role.Switch, onValueChange = onChange).fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 20.dp, vertical = 10.dp),
    horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f)) {
        Text(title, style = MaterialTheme.typography.bodyLarge)
        if (detail != null) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Switch(checked, null, enabled = enabled)
}

@Composable
fun WideButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) =
    Button(onClick, modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp).heightIn(min = 52.dp), enabled) { Text(text) }

/** Un renglón que se edita en un diálogo. `check` devuelve el error, o null si el valor sirve. */
@Composable
fun TextLine(
    title: String, value: String, empty: String = "Sin definir", max: Int = 255, number: Boolean = false, suffix: String = "",
    hint: String? = null, check: (String) -> String? = { null }, onSave: suspend (String) -> Unit,
) {
    var editing by rememberSaveable { mutableStateOf(false) }
    Line(title, value.ifEmpty { empty } + (if (value.isEmpty()) "" else suffix), onClick = { editing = true })
    if (editing) TextDialog(title, value, max, number, hint, check, { editing = false }, onSave)
}

@Composable
fun TextDialog(
    title: String, initial: String, max: Int = 255, number: Boolean = false, hint: String? = null,
    check: (String) -> String? = { null }, onClose: () -> Unit, onSave: suspend (String) -> Unit,
) {
    var text by rememberSaveable { mutableStateOf(initial) }
    val run = rememberRunner()
    val error = check(text.trim())
    val help: (@Composable () -> Unit)? = (error ?: hint)?.let { message -> { Text(message) } }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                text, { if (it.length <= max) text = it }, Modifier.fillMaxWidth(), isError = error != null,
                supportingText = help, singleLine = max <= 60 || number,
                keyboardOptions = KeyboardOptions(keyboardType = if (number) KeyboardType.Number else KeyboardType.Text),
            )
        },
        confirmButton = { TextButton({ run { onSave(text.trim()); onClose() } }, enabled = error == null && !run.busy) { Text("Guardar") } },
        dismissButton = { TextButton(onClose) { Text("Cancelar") } },
    )
}

@Composable
fun Confirm(title: String, text: String, action: String, onClose: () -> Unit, onConfirm: suspend () -> Unit) {
    val run = rememberRunner()
    AlertDialog(
        onDismissRequest = onClose, title = { Text(title) }, text = { Text(text) },
        confirmButton = { TextButton({ run { onConfirm(); onClose() } }, enabled = !run.busy) { Text(action) } },
        dismissButton = { TextButton(onClose) { Text("Cancelar") } },
    )
}

fun between(min: Int, max: Int): (String) -> String? = { t -> if (t.toIntOrNull()?.let { it in min..max } == true) null else "Tiene que ser un número entre $min y $max" }
val required: (String) -> String? = { if (it.isEmpty()) "No puede quedar vacío" else null }

private val spanish = Locale.forLanguageTag("es-UY")
private val dayTime = DateTimeFormatter.ofPattern("EEE d 'de' MMM, HH:mm", spanish)
private val timeOnly = DateTimeFormatter.ofPattern("HH:mm", spanish)

fun whenText(iso: String?): String {
    val at = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }?.atZone(ZoneId.systemDefault()) ?: return ""
    val today = java.time.LocalDate.now()
    return when (at.toLocalDate()) {
        today -> "Hoy, ${timeOnly.format(at)}"
        today.minusDays(1) -> "Ayer, ${timeOnly.format(at)}"
        else -> dayTime.format(at).replaceFirstChar(Char::uppercase)
    }
}

fun agoText(from: Instant, now: Instant): String {
    val s = maxOf(0, Duration.between(from, now).seconds)
    return if (s < 60) "Hace $s s" else "Hace ${s / 60} min"
}

fun clock(seconds: Long) = "%d:%02d".format(maxOf(0, seconds) / 60, maxOf(0, seconds) % 60)
