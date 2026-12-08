# Exclusión mutua entre los runners QA locales; no modifica servicios ni datos.
function Open-QARunLock {
    $mutex = [Threading.Mutex]::new($false, 'Local\tfm-inc001-qa-regression')
    try {
        $acquired = $mutex.WaitOne(0)
    } catch [Threading.AbandonedMutexException] {
        $acquired = $true
    }
    if (-not $acquired) {
        $mutex.Dispose()
        throw 'Otra suite QA está en ejecución. Esperar su cierre; no ejecutar en paralelo.'
    }
    return $mutex
}

function Close-QARunLock($mutex) {
    if ($null -ne $mutex) {
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
}
