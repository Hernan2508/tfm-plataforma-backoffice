Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-OperationalMetricSummary {
    param([string[]]$Lines)
    $rows = @(foreach ($line in $Lines) {
        try { $v = $line | ConvertFrom-Json -ErrorAction Stop } catch { continue }
        if ($v.PSObject.Properties.Name -notcontains 'elapsed_ms' -or $v.PSObject.Properties.Name -notcontains 'operation') { continue }
        if ($v.operation -notmatch '^(jobs\.process|job\.(import|validate|export)|signals\.distribute|metadata\.read|accounts\.list|masters\.(versions\.list|facets\.read)|scheduler\.claim)$') { continue }
        $duration = 0.0
        if (-not [double]::TryParse([string]$v.elapsed_ms, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$duration) -or -not [double]::IsFinite($duration) -or $duration -lt 0) { continue }
        [pscustomobject]@{operation=[string]$v.operation;duration=$duration}
    })
    @(foreach ($group in $rows | Group-Object operation) {
        $sorted = @($group.Group.duration | Sort-Object)
        [pscustomobject]@{operation=$group.Name;samples=$sorted.Count;p50_ms=$sorted[[Math]::Max(0,[Math]::Ceiling($sorted.Count*.5)-1)];p95_ms=$sorted[[Math]::Max(0,[Math]::Ceiling($sorted.Count*.95)-1)];max_ms=$sorted[-1]}
    })
}

function Get-ProjectOperationalObservation {
    param([ValidateRange(1,12)][int]$Samples=3, [ValidateRange(2,60)][int]$IntervalSeconds=5)
    $root = Split-Path -Parent $PSScriptRoot
    $inventory = Get-Content -LiteralPath (Join-Path $root '.artifacts/daily-runtime.json') -Raw | ConvertFrom-Json
    if ($inventory.project -cne 'tfm-inc001-local' -or @($inventory.containers).Count -ne 8) { throw 'Se requiere el inventario diario de ocho servicios.' }
    $observations = @(for ($i=0; $i -lt $Samples; $i++) {
        $sample = @(foreach ($item in $inventory.containers) {
            $identity = & docker inspect --format '{{.Id}} {{.Image}}' $item.id
            if ($LASTEXITCODE -ne 0 -or $identity -cne ($item.id+' '+$item.image)) { throw 'El servicio difiere del inventario publicado.' }
            $raw = & docker stats --no-stream --format '{{json .}}' $item.id
            if ($LASTEXITCODE -ne 0) { throw 'No se pudo medir el servicio.' }
            $value = $raw | ConvertFrom-Json
            [pscustomobject]@{service=$item.service;cpu=$value.CPUPerc;memory=$value.MemUsage;pids=$value.PIDs}
        })
        [pscustomobject]@{utc=[DateTimeOffset]::UtcNow.ToString('o');services=$sample}
        if ($i+1 -lt $Samples) { Start-Sleep -Seconds $IntervalSeconds }
    })
    $metrics = @(foreach ($item in $inventory.containers | Where-Object service -in @('backend','backend-private','platform-worker')) {
        # Parse in memory and discard all non-whitelisted content; never persist raw logs.
        $raw = & docker logs --since 15m --tail 1500 $item.id 2>&1
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo consultar la ventana de métricas.' }
        [pscustomobject]@{service=$item.service;operations=@(Get-OperationalMetricSummary -Lines @($raw | ForEach-Object { [string]$_ }))}
    })
    [pscustomobject]@{kind='operational-observation';utc=[DateTimeOffset]::UtcNow.ToString('o');samples=$observations;metrics=$metrics;limits='Ventana limitada a 15 minutos/1500 líneas por servicio. Percentiles de esa muestra; no SLA ni prueba de carga. CPU/RAM de contenedores no se suman a WSL.'}
}

Export-ModuleMember -Function Get-ProjectOperationalObservation,Get-OperationalMetricSummary
