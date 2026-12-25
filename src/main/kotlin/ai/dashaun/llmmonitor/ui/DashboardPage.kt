@file:JvmName("DashboardPage")

package ai.dashaun.llmmonitor.ui

import androidx.compose.runtime.Composable
import org.jetbrains.compose.web.attributes.ButtonType
import org.jetbrains.compose.web.attributes.LinkRel
import org.jetbrains.compose.web.attributes.href
import org.jetbrains.compose.web.attributes.rel
import org.jetbrains.compose.web.attributes.type
import org.jetbrains.compose.web.dom.*
import org.springframework.experimental.compose.servlet.composeDocument
import org.springframework.web.servlet.View

/** Must match [ai.dashaun.llmmonitor.LlmMonitorApplication.VERSION]; the JS reloads on mismatch. */
private const val VERSION = "0.1.655"

/**
 * The whole dashboard document, callable from Java as `DashboardPage.dashboardView()`.
 * Static skeleton only: dashboard.js fills every dynamic region after load.
 */
fun dashboardView(): View = composeDocument(key = "llm-monitor") {
    Html(attrs = { attr("lang", "en"); attr("data-theme", "aurora") }) {
        Head {
            Meta(attrs = { attr("charset", "utf-8") })
            Meta(attrs = {
                attr("name", "viewport")
                attr("content", "width=device-width,initial-scale=1")
            })
            Title { Text("LLM Monitor") }
            Link(attrs = { rel(LinkRel.Preconnect); href("https://fonts.googleapis.com") })
            Link(attrs = {
                rel(LinkRel.Preconnect)
                href("https://fonts.gstatic.com")
                attr("crossorigin", "")
            })
            Link(attrs = {
                rel(LinkRel.Stylesheet)
                href("https://fonts.googleapis.com/css2?family=Chakra+Petch:ital,wght@0,400;0,500;0,600;0,700;1,500&family=JetBrains+Mono:wght@400;500;600&display=swap")
            })
            Link(attrs = { rel(LinkRel.Stylesheet); href("/web/styles.css") })
        }
        Body {
            ToastPill()
            LogModal()
            App()
            HexMode()
            Script(attrs = { attr("src", "/web/expert_map.js?v=$VERSION") })
            Script(attrs = { attr("src", "/web/dashboard.js?v=$VERSION") })
        }
    }
}

@Composable
private fun ToastPill() {
    Div(attrs = { classes("toast-pill"); id("toast-pill") })
}

@Composable
private fun LogModal() {
    Div(attrs = { classes("log-modal"); id("log-modal") }) {
        Div(attrs = { classes("log-modal-box") }) {
            H3 { Text("Name this log") }
            TextInput(attrs = {
                id("log-name")
                attr("maxlength", "80")
                attr("placeholder", "e.g. long context test")
                attr("aria-label", "Log name")
            })
            Div(attrs = { classes("log-modal-actions") }) {
                Button(attrs = { type(ButtonType.Button); classes("tool", "primary"); id("log-save") }) {
                    Text("Save log")
                }
                Button(attrs = { type(ButtonType.Button); classes("tool"); id("log-discard") }) {
                    Text("Discard")
                }
            }
        }
    }
}

@Composable
private fun App() {
    Div(attrs = { classes("app") }) {
        Side()
        MainPane()
    }
}

@Composable
private fun Side() {
    Aside(attrs = { classes("side"); id("side") }) {
        TextInput(attrs = {
            id("filter")
            attr("placeholder", "filter charts...")
            attr("style", "display:none")
        })
        Div(attrs = { classes("side-top") }) {
            Div(attrs = { classes("block"); attr("data-block", "model") }) {
                Div(attrs = { classes("model-split") }) {
                    Div(attrs = { classes("side-ctl") }) {
                        Button(attrs = {
                            type(ButtonType.Button)
                            classes("tool", "active")
                            id("side-w-up")
                            title("Wider sidebar")
                            attr("aria-label", "Increase sidebar width")
                        }) { Text("+") }
                        Button(attrs = {
                            type(ButtonType.Button)
                            classes("tool", "active")
                            id("side-w-down")
                            title("Narrower sidebar")
                            attr("aria-label", "Decrease sidebar width")
                        }) { Text("−") }
                    }
                    Div(attrs = { classes("model-head") }) {
                        P(attrs = { classes("sec") }) { Text("Model state") }
                        Div(attrs = { classes("status"); id("s-status") }) {
                            Span(attrs = { classes("status-dot") })
                            Span(attrs = { id("s-status-txt") }) { Text("offline") }
                        }
                    }
                }
                Metric("Decode speed", "s-decode", "hold", "tokens per second")
                Metric("Prefill speed", "s-prefill", "hold", "tokens per second")
                Div(attrs = {
                    classes("hex-wrap")
                    id("hex-wrap")
                    title("MoE expert routing activity")
                })
                Div(attrs = { classes("hex-cap"); id("hex-cap") }) {
                    Text("Experts light up while decoding")
                }
                Div(attrs = { classes("ctx-row") }) {
                    Span { Text("Context") }
                    Span(attrs = { id("s-ctx-pct") }) { Text("—") }
                }
                Div(attrs = { classes("ctx-hex-wrap"); id("ctx-hex-wrap") })
                KvRow("Context", "s-ctx-tok")
                KvRow("In queue", "s-queue", "0")
            }
        }
        Div(attrs = { classes("block"); attr("data-block", "averages") }) {
                P(attrs = { classes("sec") }) { Text("Active averages") }
                Metric("Decode avg", "s-decode-avg", null, null)
                Metric("Prefill avg", "s-prefill-avg", null, null)
            }
            Div(attrs = { classes("block"); attr("data-block", "gpu") }) {
                P(attrs = { classes("sec") }) { Text("GPU") }
                KvRow("GPU load", "s-gpu-util")
                KvRow("GPU temp", "s-gpu-temp")
                KvRow("GPU power", "s-gpu-pow")
                KvRow("VRAM", "s-gpu-mem")
                KvRow("Cached experts", "s-experts")
                KvRow("In VRAM", "s-experts-gib")
            }
            Div(attrs = { classes("block"); attr("data-block", "sys") }) {
                P(attrs = { classes("sec") }) { Text("System") }
                P(attrs = {
                    classes("host-stats-note")
                    id("host-stats-note")
                    hidden()
                }) {
                    Text("Host CPU and disk charts need Linux. Engine metrics still update.")
                }
                KvRow("CPU", "s-cpu-info")
                KvRow("CPU load", "s-cpu")
                KvRow("PCIe", "s-pcie")
                Div(attrs = { id("host-disks") })
                KvRow("System RAM", "s-ram")
            }
    }
}

@Composable
private fun Metric(label: String, id: String, valueClass: String?, sub: String?) {
    Div(attrs = { classes("metric") }) {
        Span(attrs = { classes("metric-lbl") }) { Text(label) }
        Span(attrs = {
            classes("metric-val")
            if (valueClass != null) classes(valueClass)
            this.id(id)
        }) { Text("—") }
        if (sub != null) {
            Span(attrs = { classes("metric-sub") }) { Text(sub) }
        }
    }
}

@Composable
private fun KvRow(label: String, id: String, initial: String? = null) {
    Div(attrs = { classes("kv") }) {
        Span { Text(label) }
        B(attrs = { id(id) }) { Text(initial ?: "—") }
    }
}

@Composable
private fun MainPane() {
    Main(attrs = { classes("main") }) {
        Div(attrs = { classes("top") }) {
            H1(attrs = { id("title") }) { Text("LLM Monitor") }
            Div(attrs = { classes("model-name"); id("s-model") }) { Text("—") }
            Div(attrs = { classes("model-name"); id("s-engine") })
            Div(attrs = { classes("hdr-tools") }) {
                IconToolButton("btn-screensaver", "Screensaver",
                    "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z")
                IconToolButton("btn-hex", "Hex dashboard",
                    "M21 12l-4.5 7.79h-9L3 12l4.5-7.79h9L21 12z")
                IconToolButton("btn-settings", "Settings",
                    "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.63-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z")
            }
        }
        Div(attrs = { classes("btn-row") }) {
            Div(attrs = { classes("tabs"); id("view-tabs") }) {
                Button(attrs = { type(ButtonType.Button); attr("data-view", "charts"); classes("active") }) {
                    Text("Charts")
                }
                Button(attrs = { type(ButtonType.Button); attr("data-view", "requests") }) {
                    Text("Requests")
                }
            }
            Button(attrs = {
                type(ButtonType.Button)
                classes("tool")
                id("btn-logs")
                title("Browse and compare saved logs")
            }) { Text("Logs") }
            Button(attrs = {
                type(ButtonType.Button)
                classes("tool")
                id("btn-log")
                title("Record a log session")
            }) { Text("Start log") }
            Div(attrs = { classes("spacer") })
            Div(attrs = { classes("ranges"); id("ranges") })
            Select(attrs = {
                classes("tool-select")
                id("hist-engine")
                title("Chart a single engine's history")
            }) {
                Option(value = "") { Text("headline") }
            }
            Button(attrs = {
                type(ButtonType.Button)
                classes("tool", "active")
                id("chart-h-up")
                title("Taller graphs")
                attr("aria-label", "Increase graph height")
            }) { Text("+") }
            Button(attrs = {
                type(ButtonType.Button)
                classes("tool", "active")
                id("chart-h-down")
                title("Shorter graphs")
                attr("aria-label", "Decrease graph height")
            }) { Text("−") }
        }
        Div(attrs = { classes("main-pane"); id("main-pane") }) {
            Div(attrs = { classes("chart-list"); id("chart-list") })
            Div(attrs = { classes("req-wrap"); id("req-wrap") }) {
                Div(attrs = { classes("chart") }) {
                    Table(attrs = { classes("req-table") }) {
                        Thead { Tr(attrs = { id("req-head") }) }
                        Tbody(attrs = { id("req-body") })
                    }
                }
            }
        }
        SettingsWrap()
        LogsWrap()
    }
}

@Composable
private fun IconToolButton(id: String, label: String, pathD: String) {
    Button(attrs = {
        type(ButtonType.Button)
        classes("tool")
        this.id(id)
        title(label)
        attr("aria-label", label)
    }) {
        TagElement<kotlinx.browser.dom.Element>("svg", {
            attr("viewBox", "0 0 24 24")
            attr("width", "20")
            attr("height", "20")
            attr("fill", "currentColor")
            attr("aria-hidden", "true")
        }) {
            TagElement<kotlinx.browser.dom.Element>("path", { attr("d", pathD) }) { }
        }
    }
}

@Composable
private fun SettingsWrap() {
    Div(attrs = { classes("settings-wrap"); id("settings-wrap") }) {
        Div(attrs = { classes("settings-panel") }) {
            Div(attrs = { classes("settings-head") }) {
                Div(attrs = { classes("sh-top") }) {
                    H2 { Text("Settings") }
                    Button(attrs = {
                        type(ButtonType.Button)
                        classes("tool", "primary")
                        id("set-save")
                    }) { Text("Save configuration") }
                }
                P {
                    Text("Everything here is saved to ")
                    Code { Text("config.json") }
                    Text(" on the monitor host and applies to every browser that opens this dashboard. Click ")
                    B { Text("Save configuration") }
                    Text(" to persist changes.")
                }
            }
            Div(attrs = { classes("settings-grid") }) {
                Section(attrs = { classes("set-block") }) {
                    H3 { Text("Preferences") }
                    Div(attrs = { classes("set-row") }) {
                        Label {
                            Text("UI refresh (ms)")
                            NumberInput(attrs = {
                                id("set-ui-ms")
                                attr("min", "100")
                                attr("max", "5000")
                                attr("step", "50")
                            })
                        }
                        Label {
                            Text("Default chart window")
                            Select(attrs = { id("set-default-win") }) {
                                Option("60") { Text("60 sec") }
                                Option("180") { Text("3 min") }
                                Option("600") { Text("10 min") }
                                Option("3600") { Text("1 hr") }
                                Option("43200") { Text("12 hr") }
                            }
                        }
                        Label(attrs = { classes("full") }) {
                            CheckboxInput(attrs = { id("set-reduce-motion") })
                            Text(" Reduce chart glow")
                        }
                        Label {
                            Text("Temperature unit")
                            Select(attrs = { id("set-temp-unit") }) {
                                Option("celsius") { Text("Celsius (°C)") }
                                Option("fahrenheit") { Text("Fahrenheit (°F)") }
                            }
                        }
                        Label {
                            Text("Prefill hex grid")
                            Select(attrs = { id("set-hex-idle-prefill") }) { HexIdleOptions() }
                        }
                        Label {
                            Text("Context hex grid")
                            Select(attrs = { id("set-hex-idle-ctx") }) { HexIdleOptions() }
                        }
                    }
                }
                Section(attrs = { classes("set-block") }) {
                    H3 { Text("Polling & history") }
                    Div(attrs = { classes("set-row") }) {
                        Label {
                            Text("Engine poll (seconds)")
                            NumberInput(attrs = {
                                id("set-poll-s")
                                attr("min", "0.1")
                                attr("max", "60")
                                attr("step", "0.05")
                            })
                        }
                        Label {
                            Text("History retention (hours)")
                            NumberInput(attrs = {
                                id("set-retention-h")
                                attr("min", "1")
                                attr("max", "720")
                                attr("step", "1")
                            })
                        }
                        Div(attrs = { classes("full") }) {
                            Span(attrs = { classes("disk-label") }) { Text("Disk devices") }
                            Div(attrs = { classes("disk-list"); id("set-disks") })
                        }
                    }
                }
                Section(attrs = { classes("set-block") }) {
                    H3 { Text("Appearance") }
                    Div(attrs = { classes("theme-pick"); id("theme-pick") })
                }
                Section(attrs = { classes("set-block") }) {
                    H3 { Text("Engines") }
                    Label(attrs = {
                        classes("settings-engine-label")
                        attr("style", "display:block;margin-bottom:10px")
                    }) {
                        Text("Sidebar & charts source")
                        Select(attrs = {
                            id("set-display-engine")
                            attr("style", "display:block;width:100%;max-width:360px;margin-top:8px;font-size:19px")
                        })
                    }
                    Div(attrs = { classes("eng-list"); id("eng-list") })
                    Button(attrs = { type(ButtonType.Button); classes("tool"); id("eng-add") }) {
                        Text("Add engine")
                    }
                }
                Section(attrs = { classes("set-block", "graph-order") }) {
                    H3 { Text("Graph order") }
                    Div(attrs = { classes("gorder-list"); id("chart-order-list") })
                }
            }
            Div(attrs = { classes("set-actions") }) {
                Button(attrs = { type(ButtonType.Button); classes("tool"); id("set-reload") }) {
                    Text("Reload from server")
                }
                Span(attrs = { classes("set-status"); id("set-status") })
                Span(attrs = { classes("set-note"); id("set-writable") })
            }
        }
    }
}

@Composable
private fun HexIdleOptions() {
    Option("raindrop") { Text("Raindrop") }
    Option("raining") { Text("Raining") }
    Option("flame") { Text("Flame") }
    Option("matrix") { Text("Matrix") }
    Option("snake") { Text("Snake") }
    Option("random") { Text("Random") }
}

@Composable
private fun LogsWrap() {
    Div(attrs = { classes("logs-wrap"); id("logs-wrap") }) {
        Div(attrs = { classes("logs-panel") }) {
            Div(attrs = { classes("logs-head") }) {
                H2 { Text("Logs") }
                P {
                    Text("Recorded sessions are kept until you delete them. Pick two or more logs, then Compare: every metric shows each log's average as a percentage of the first log you picked.")
                }
            }
            Div(attrs = { id("logs-list") })
            Div(attrs = { classes("logs-actions") }) {
                Button(attrs = {
                    type(ButtonType.Button)
                    classes("tool")
                    id("logs-compare-btn")
                }) { Text("Compare selected") }
                Span(attrs = { classes("set-status"); id("logs-status") })
            }
            Div(attrs = { classes("logs-compare"); id("logs-compare") })
        }
    }
}

@Composable
private fun HexMode() {
    Div(attrs = { classes("hex-mode"); id("hex-mode") }) {
        Div(attrs = { classes("hex-mode-field"); id("hex-mode-field") })
    }
}