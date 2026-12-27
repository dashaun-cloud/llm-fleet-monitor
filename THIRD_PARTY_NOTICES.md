# Third-Party Notices

This project is a Java and Spring Boot port inspired by and based in part on
the original GRiM `llm-monitor` project.

## GRiM llm-monitor

- Source: `http://grim.futile.net:3000/GRiM/llm-monitor`
- Copyright: Copyright (c) 2025 subaru4wd
- License: MIT License

The original `llm-monitor` Python dashboard, its engine adapters, and its
front-end behavior (including the MoE expert map) informed this port. The
original project is distributed under the MIT License:

```text
MIT License

Copyright (c) 2025 subaru4wd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Basalt expert map

The MoE expert map drawing behavior is adapted from the Basalt serve web
dashboard (`expert_map.js`) and ported into `src/main/resources/static/web/expert_map.js`.

## Apache License 2.0

The Java/Spring Boot port and its original additions are licensed under the
Apache License, Version 2.0. See [LICENSE](LICENSE). The MIT copyright notice
and permission notice above are included for the portions derived from the
original GRiM `llm-monitor` project.
