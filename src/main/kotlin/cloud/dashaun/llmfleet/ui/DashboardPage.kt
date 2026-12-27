@file:JvmName("DashboardPage")

package cloud.dashaun.llmfleet.ui

import androidx.compose.runtime.Composable
import org.jetbrains.compose.web.attributes.LinkRel
import org.jetbrains.compose.web.attributes.href
import org.jetbrains.compose.web.attributes.rel
import org.jetbrains.compose.web.dom.*
import org.springframework.experimental.compose.servlet.composeDocument
import org.springframework.web.servlet.View

/** Must match [cloud.dashaun.llmfleet.LlmFleetMonitorApplication.VERSION]; the JS reloads on mismatch. */
private const val VERSION = "0.1.661"

/**
 * The whole fleet dashboard document, callable from Java as
 * `DashboardPage.dashboardView()`. Static shell only: fleet.js builds one card
 * per configured engine (MoE honeycomb + context meters) from /api/state.
 */
fun dashboardView(): View = composeDocument(key = "llm-monitor") {
    Html(attrs = { attr("lang", "en"); attr("data-theme", "aurora") }) {
        Head {
            Meta(attrs = { attr("charset", "utf-8") })
            Meta(attrs = {
                attr("name", "viewport")
                attr("content", "width=device-width,initial-scale=1,viewport-fit=cover")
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
            Div(attrs = { classes("fleet-shell") }) {
                Div(attrs = { classes("fleet-head") }) {
                    Div(attrs = { classes("fleet-title") }) {
                        H1 { Text("LLM Monitor") }
                        P(attrs = { classes("fleet-sub") }) {
                            Text("MoE activity and live contexts across the fleet")
                        }
                    }
                    Div(attrs = { classes("fleet-summary"); id("fleet-summary") }) {
                        Span(attrs = { classes("summary-item"); id("sum-online") }) { Text("— online") }
                        Span(attrs = { classes("summary-item"); id("sum-streams") }) { Text("— active streams") }
                        Span(attrs = { classes("summary-item"); id("sum-updated") }) { Text("waiting for poll") }
                    }
                }
                Main(attrs = { classes("fleet"); id("fleet") }) {
                    Div(attrs = { classes("fleet-empty"); id("fleet-empty") }) {
                        Text("Waiting for engine state…")
                    }
                }
            }
            Script(attrs = { attr("src", "/web/expert_map.js?v=$VERSION") })
            Script(attrs = { attr("src", "/web/fleet.js?v=$VERSION") })
        }
    }
}
