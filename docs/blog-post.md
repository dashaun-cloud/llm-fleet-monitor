---
title: "llm-fleet-monitor: a Java fleet dashboard for local LLMs"
date: 2026-12-27T09:00:00-06:00
draft: true
description: "How I ported a Python LLM monitor to Java 25 and Spring Boot, focused it on MoE honeycomb maps and live contexts, and shipped it with Compose HTML."
tags: [spring-boot, java, compose-html, cloud-foundry, llm, homelab]
---

**The short version.** I ported the GRiM llm-monitor dashboard from Python to Java 25 and Spring Boot 4.2.1.1. I removed the charts and history views because Grafana LGTM already covers them. The result is llm-fleet-monitor, a single fleet dashboard with one live card per local LLM engine, a MoE honeycomb map, active streams, and context meters for every stream. I built the page shell with Spring and Compose HTML from the experimental spring-compose-html project, then deployed the app to Cloud Foundry with SLSA Build Level 3 releases.

## Why build llm-fleet-monitor?

My homelab runs several inference engines for different hardware and workloads. Some serve Mixture-of-Experts models. Some run on NVIDIA GPUs. Some run on AMD or Apple Silicon. Each engine has its own API shape and its own view of context and activity.

The original [GRiM llm-monitor](http://grim.futile.net:3000/GRiM/llm-monitor) watches these engines from one dashboard. It shows speeds, GPU state, charts, requests, logs, and hex grids. I used it and liked it. I also wanted a Java version that I could run in my Cloud Foundry environment and extend with the rest of my delivery workflow.

Grafana already collects the long-running metrics history in my LGTM stack. I did not need a second time-series database in the monitor. I needed one focused view of the fleet: which models are active, how the MoE experts fire, which streams are open, and how much context each stream holds.

## What did the port include?

The Java backend uses Java 25, Spring Boot 4.2.1.1, and Maven. The main package is `cloud.dashaun.llmfleet`. Each engine type has an adapter that normalizes its state into one model:

- Basalt and Strata use JSON `/metrics`, `/health`, and `/slots`.
- llama.cpp uses `/health`, `/props`, and `/slots`.
- vLLM and Tensorfold use Prometheus `/metrics` plus `/v1/models`.
- Ollama uses `/api/tags`, `/api/ps`, and `/api/version`.
- Seppia uses Prometheus `/metrics` and `/v1/models`.
- `auto` probes the endpoint and selects a supported adapter.

The app reads engine state over HTTP. It never restarts an engine or loads a model. A virtual thread polls each engine, so a slow or unreachable host does not delay the other cards. The browser calls one JSON endpoint, `/api/state`, and renders the fleet from that response.

## Why did the UI become a single fleet wall?

The first port kept the original layout: one engine at a time, a sidebar, charts, requests, logs, and a settings panel. That layout worked, but it duplicated what Grafana already does.

I changed the product to one fleet wall. Each configured engine gets one card. Each card shows:

- Status, model name, engine name, decode speed, prefill speed, queued requests, and active streams.
- A MoE honeycomb map for that engine.
- A Contexts section with one hex-fill meter per stream when the engine exposes slots.
- An active stream count and aggregate KV meter for vLLM and Tensorfold.
- A clear note when the engine does not expose per-stream context.

Basalt, Strata, and llama.cpp expose slots, so their cards list every stream with used and total context tokens. vLLM and Tensorfold expose active counts and aggregate KV usage. Ollama exposes a context cap but no active stream count or used tokens. The UI shows the facts each engine provides and labels what it does not provide.

![The llm-fleet-monitor fleet wall with six engine cards busy during a decode sweep, each card carrying a MoE honeycomb map and live context meters](docs/social-preview.png)

*Figure 1. The fleet wall during a 32-stream decode sweep: six engines busy, honeycomb maps firing, and context meters climbing.*

![Animated capture of the same fleet wall: honeycomb maps fire and stream counts change across sixteen seconds of live decoding](docs/fleet-activity.gif)

*Figure 2. Sixteen seconds of live fleet activity while all six engines decode at concurrency 32.*

## How does the Spring and Compose HTML UI work?

I used [Fullstack rendering with Spring and Compose HTML](https://spring.io/blog/2026/12/08/fullstack-rendering-with-spring-and-compose-html) as the guide for the page layer. The Spring team published that post on December 8, 2026. The project is still a SNAPSHOT, but it works for this dashboard.

The page shell lives in Kotlin with Compose HTML. A small Spring MVC controller returns the `ComposeHtmlView`. The rest of the application stays in Java. The Java side owns the adapters, state normalization, and the REST endpoint. The Kotlin side renders the document skeleton, and static JavaScript and CSS handle the live card updates, honeycomb canvas, and context meters.

Compose HTML gave me typed HTML with no template files and no template expression language. The page shell is compiled with the Kotlin Compose compiler plugin and the Compose HTML lowering plugin. The dependencies come from the Google Maven repository and the JetBrains Compose development repository. The Spring Compose HTML webmvc artifact is still a SNAPSHOT, so I published a release version to my private Nexus repository for CI builds.

This was my first UI-centric project in a long time. It gave me a chance to evaluate the new project in a real dashboard with live data, many cards, canvas overlays, and motion. I now have concrete feedback for the Spring and Compose HTML teams. I also saw where the experience is smooth and where the setup still needs work, especially around Maven builds, SNAPSHOT artifacts, and the boundary between server-rendered Compose HTML and live browser visuals.

## What changed during the build?

The UI changed a lot after the first working port.

- Each card gets its own `ExpertMap` instance. An early singleton map could only drive one honeycomb at a time. The new factory lets every card animate independently.
- I added a reusable context meter for each stream. The meter uses the same hex language as the honeycomb and shows used tokens, capacity, and percent.
- The status line moved to its own row above the model title. A long model name such as qwen4-35b-a3b-unbound-basalt no longer breaks when the status text changes.
- The fleet fits six cards on one row at desktop widths and fills the viewport height. Cards stretch to equal heights, and the header, honeycomb, caption, and Contexts rows align across the row.
- The layout adapts from wide desktop to tablet and phone widths. Mobile cards stack in one column and keep the stats and stream meters readable.
- The idle honeycomb behavior changed. An idle map fades to black over 30 seconds. Then random hex drips fall from the top of the map to the bottom.
- Busy engines without expert telemetry, such as vLLM and Tensorfold, show synthetic honeycomb activity. The caption states that the activity is synthetic.
- Benchmarks created harsh flashing. I lowered spark frequency and brightness, removed additive white flashes, slowed the decay, and softened prefill bands.
- The honeycomb SVG viewBox and canvas backing store now use the exact CSS box size. This fixed the alignment drift between the base hex grid and the canvas overlays.
- Status colors now match state. Generating is green, thinking is blue, busy and queued are amber, and idle is muted.

## How does the final version run in production?

The app runs on Cloud Foundry on tetsube in the `dashaun-cloud` organization and `prod` space. The route is [llm-fleet-monitor.dashaun.cloud](https://llm-fleet-monitor.dashaun.cloud).

The manifest uses the Java 25 buildpack on `cflinuxfs4` with 1 GB of memory and an HTTP health check on `/actuator/health/readiness`. Cloud Foundry injects `PORT`. The app reads engine configuration from the `LLM_FLEET_CONFIG` environment variable and resolves `${ENV_VAR}` placeholders at startup, so the Zephyrus API key stays in a Cloud Foundry environment variable and never enters the repository.

Releases follow the same flow as my other dashaun-cloud Spring Boot services. A release tag triggers the central SLSA Build Level 3 workflow. The build runs on isolated GitHub-hosted runners, creates a CycloneDX SBOM, signs provenance and SBOM attestations with Sigstore, publishes the JAR to a private Nexus release repository, and submits the SBOM to OWASP Dependency-Track. The deploy workflow verifies the attestations, checks Dependency-Track findings, runs a rolling deployment with a health check and rollback, and reports the outcome to my Chronicle service.

The repository is [dashaun-cloud/llm-fleet-monitor](https://github.com/dashaun-cloud/llm-fleet-monitor). It uses the Apache License 2.0. The original GRiM llm-monitor is MIT licensed, so the repository keeps its copyright and permission notice in THIRD_PARTY_NOTICES.md.

## What comes next?

The next step is to collect feedback from real use and from the Spring Compose HTML experiment. I also want to add agent attribution per model. The engine APIs do not report caller identity, but AgentRouter metrics include app and agent labels for each model. That data can add a useful second layer to each card.

## Frequently asked questions

### What is llm-fleet-monitor?

llm-fleet-monitor is a Java 25 and Spring Boot dashboard for a local LLM fleet. It shows one live card per engine with a MoE honeycomb map, active streams, and context use.

### Does it replace Grafana?

No. Grafana LGTM stores metrics history and dashboards. llm-fleet-monitor focuses on the live MoE map and the context streams that Grafana does not show in the same view.

### Which engines show context for every stream?

Basalt, Strata, and llama.cpp expose slots, so the dashboard lists every stream. vLLM and Tensorfold show the active stream count and aggregate KV usage. Ollama shows the context cap only.

### Can it run on Cloud Foundry?

Yes. The repository includes a Cloud Foundry manifest, supports the `PORT` variable, reads configuration from `LLM_FLEET_CONFIG`, and deploys through a verified SLSA workflow.

### Is Spring Compose HTML ready for production?

The Spring Compose HTML integration is still a SNAPSHOT. It worked for this project, and the page shell is simple to test. Keep that status in mind for your own risk review.

### Does it show which agent is using a model?

Not yet. The engine APIs do not report caller identity. AgentRouter metrics carry app and agent labels, and those can be added as a later card feature.

## Links

- [llm-fleet-monitor dashboard](https://llm-fleet-monitor.dashaun.cloud)
- [llm-fleet-monitor source](https://github.com/dashaun-cloud/llm-fleet-monitor)
- [Fullstack rendering with Spring and Compose HTML](https://spring.io/blog/2026/12/08/fullstack-rendering-with-spring-and-compose-html)
- [Original GRiM llm-monitor](http://grim.futile.net:3000/GRiM/llm-monitor)
- [AI Infrastructure on dashaun.cloud](https://dashaun.cloud/environments/ai-infrastructure.html)
