# Turns one Trivy JSON report into the findings list every scanner of
# security.yml uploads: one entry per CVE and package. $scope names the image or
# source; empty, it is the report's image name without registry, tag or digest.
# cvss and published are what the RHACS rule in acs.jq reads: the highest CVSS
# v3 score any source gives (null when none does) and the publish date
# (YYYY-MM-DD, null when Trivy has none), because RHACS rates a CVE by its score,
# not by the severity Trivy picks.
(if $scope == "" then
  (.ArtifactName // "") | split("/") | last | split("@") | first | split(":") | first
else $scope end) as $component
| [ (.Results // [])[] | (.Vulnerabilities // [])[]
    | { id: .VulnerabilityID,
        url: (.PrimaryURL // ""),
        severity: (.Severity // "unknown"),
        scope: $component,
        pkg: (.PkgName + " " + .InstalledVersion),
        fixed: (.FixedVersion // ""),
        cvss: ([(.CVSS // {})[] | .V3Score // empty] | max),
        published: (.PublishedDate // null | if . == null then null else .[0:10] end) } ]
| unique_by(.id + "|" + .pkg)
