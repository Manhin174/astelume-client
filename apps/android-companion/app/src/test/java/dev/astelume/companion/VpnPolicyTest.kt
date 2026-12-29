package dev.astelume.companion

import org.junit.Assert.assertEquals
import org.junit.Test

class VpnPolicyTest {
    @Test fun sharedCases() {
        val cases = requireNotNull(javaClass.getResourceAsStream("/vpn-policy.tsv"))
            .bufferedReader().use { it.readLines() }.drop(1)
        require(cases.isNotEmpty())
        for (line in cases) {
            val c = line.uppercase().split('\t')
            val result = transition(VpnState.valueOf(c[0]), VpnEvent.valueOf(c[1]), VpnProbe.valueOf(c[2]))
            assertEquals(line, Decision(VpnState.valueOf(c[3]), VpnAction.valueOf(c[4]), Reason.valueOf(c[5])), result)
        }
    }
}
