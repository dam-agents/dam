{{/*
Sentry, the optional extension `sentry.enabled` installs: its names, and what
the api-server is wired to when the install has it. An install that runs
Sentry elsewhere keeps setting apiServer.sentry by hand; each value given
there wins over the one `sentry.enabled` derives.
*/}}

{{- define "platform.sentry.fullname" -}}
{{- printf "%s-sentry" (include "platform.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "platform.sentry.postgres.fullname" -}}
{{- printf "%s-sentry-postgres" (include "platform.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Whether the api-server shows each Agent's Sentry switch. */}}
{{- define "platform.sentry.switch" -}}
{{- if or .Values.apiServer.sentry.enabled .Values.sentry.enabled }}true{{ end }}
{{- end }}

{{/* The Secret whose `token` the onboarder presents to the internal Sentry API. */}}
{{- define "platform.sentry.serviceTokenSecret" -}}
{{- if .Values.apiServer.sentry.serviceTokenSecret }}{{ .Values.apiServer.sentry.serviceTokenSecret }}
{{- else if .Values.sentry.enabled }}{{ include "platform.sentry.fullname" . }}-service-token
{{- end }}
{{- end }}

{{/* Whether the api-server serves the internal Sentry API. */}}
{{- define "platform.sentry.api" -}}
{{- if and (include "platform.sentry.switch" .) (include "platform.sentry.serviceTokenSecret" .) }}true{{ end }}
{{- end }}

{{/* The data check's base URL, in the cluster. */}}
{{- define "platform.sentry.dataCheckUrl" -}}
{{- if .Values.apiServer.sentry.dataCheck.url }}{{ .Values.apiServer.sentry.dataCheck.url }}
{{- else if .Values.sentry.enabled }}{{ printf "http://%s.%s.svc.cluster.local:%v" (include "platform.sentry.fullname" .) .Release.Namespace .Values.sentry.dataCheck.port }}
{{- end }}
{{- end }}

{{/* The Secret whose `token` the gate presents to the data check. */}}
{{- define "platform.sentry.dataCheckTokenSecret" -}}
{{- if .Values.apiServer.sentry.dataCheck.tokenSecret }}{{ .Values.apiServer.sentry.dataCheck.tokenSecret }}
{{- else if .Values.sentry.enabled }}{{ include "platform.sentry.fullname" . }}-data-check-token
{{- end }}
{{- end }}

{{/* The Keycloak client secret's Secret and key: the chart's, or the operator's. */}}
{{- define "platform.sentry.keycloakSecretName" -}}
{{- .Values.sentry.keycloak.existingSecret | default (printf "%s-keycloak-client" (include "platform.sentry.fullname" .)) }}
{{- end }}
{{- define "platform.sentry.keycloakSecretKey" -}}
{{- ternary .Values.sentry.keycloak.existingSecretKey "secret" (not (empty .Values.sentry.keycloak.existingSecret)) }}
{{- end }}

{{/* An image of Sentry's: repository and tag, the chart's version by default. */}}
{{- define "platform.sentry.image" -}}
{{- printf "%s:%s" .image.repository (.image.tag | default .root.Chart.AppVersion) }}
{{- end }}

{{/*
A value kept across upgrades: key `key` of the Secret `name` in the release
namespace when it exists, else a new random one of `length`. Pass
(dict "root" $ "name" N "key" K "length" L).
*/}}
{{- define "platform.sentry.kept" -}}
{{- $s := lookup "v1" "Secret" .root.Release.Namespace .name }}
{{- if and $s $s.data (hasKey $s.data .key) }}{{ index $s.data .key | b64dec }}{{ else }}{{ randAlphaNum (int .length) }}{{ end }}
{{- end }}
