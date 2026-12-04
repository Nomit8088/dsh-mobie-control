package dev.dshmobile.nativemod

import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TailnetPinnedTlsGradleTest {
  @get:Rule val certificates = TemporaryFolder()

  @Test fun pinnedTlsOverAuthenticatedSocks() {
    TailnetPinnedTlsTest.main(arrayOf(certificates.root.absolutePath))
  }
}
