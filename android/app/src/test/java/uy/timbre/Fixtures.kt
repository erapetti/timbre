package uy.timbre

import org.robolectric.RuntimeEnvironment
import uy.timbre.data.Household
import uy.timbre.data.Linked
import uy.timbre.data.Profile
import uy.timbre.data.SecretBox
import uy.timbre.data.Store

object PlainBox : SecretBox {
    override fun seal(plain: ByteArray) = plain.reversedArray()
    override fun open(sealed: ByteArray) = sealed.reversedArray()
}

const val ME = "yo"
const val PEDRO = "pedro"

fun newStore() = Store(RuntimeEnvironment.getApplication(), PlainBox)

fun linkedStore() = newStore().apply { link(Linked("token-1", Profile(ME, "Ana"), Household("casa", "Av. Italia 1234"))) }
