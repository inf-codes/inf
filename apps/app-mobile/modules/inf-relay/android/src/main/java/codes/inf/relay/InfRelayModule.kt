package codes.inf.relay

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class InfRelayModule : Module() {
  companion object {
    init { System.loadLibrary("inf_codes_mobile") }
  }

  private external fun call(input: String, blocking: Boolean): String

  override fun definition() = ModuleDefinition {
    Name("InfRelay")

    Function("control") { input: String -> call(input, false) }

    AsyncFunction("exchange") Coroutine { input: String ->
      withContext(Dispatchers.IO) { call(input, true) }
    }
  }
}
