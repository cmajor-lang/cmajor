include(${CMAKE_CURRENT_LIST_DIR}/CPM.cmake)

# An interface library which provides the include paths of the header-only boost libraries
add_library(cmaj_boost INTERFACE)

function(cmaj_add_boost_library NAME COMMIT)
    CPMAddPackage(
        NAME            boost_${NAME}
        URL             https://github.com/boostorg/${NAME}/archive/${COMMIT}.tar.gz
        VERSION         ${COMMIT}
        TLS_VERIFY      ON
        DOWNLOAD_ONLY   YES
    )

    target_include_directories(cmaj_boost SYSTEM INTERFACE ${boost_${NAME}_SOURCE_DIR}/include)
endfunction()

cmaj_add_boost_library(align               5ad7df63cd792fbdb801d600b93cad1a432f0151)
cmaj_add_boost_library(asio                e65367991cb5fbdb8a7cf218ae38f69ca9a0a9f5)
cmaj_add_boost_library(assert              e4142c28337657832b253cd8e85cc1ede8f69831)
cmaj_add_boost_library(beast               98b8be489fa7a74753a724d8d0772d90bcbed0fc)
cmaj_add_boost_library(bind                9fbfdcb3577e9427815d4f8cc25b3a25d5b9696b)
cmaj_add_boost_library(config              2bd6f0dfc52ff1fb1bd502361f4d0c750ce51d93)
cmaj_add_boost_library(core                965508d9e187d589070c5cd1853cc035b51ea3cf)
cmaj_add_boost_library(date_time           85e637cb325208c2af9af791c3a1948b4888c6cd)
cmaj_add_boost_library(endian              900fe18a117daa9ce023529b006f122ad4116749)
cmaj_add_boost_library(intrusive           07ba0e376177409c396c109807c13b7181a98ebe)
cmaj_add_boost_library(io                  342e4c6d10d586058818daa84201a2d301357a53)
cmaj_add_boost_library(logic               145778490c2d332c1411df6a5274a4b53ec3e091)
cmaj_add_boost_library(move                7c01072629d83a7b54c99de70ef535d699ebd200)
cmaj_add_boost_library(mp11                d0f3481b210a3baf49ce16d7b595ba5f4bee8ce6)
cmaj_add_boost_library(mpl                 b440c45c2810acbddc917db057f2e5194da1a199)
cmaj_add_boost_library(numeric_conversion  50a1eae942effb0a9b90724323ef8f2a67e7984a)
cmaj_add_boost_library(optional            c60db27762ff9cc16529e069c3c15f2fa898f994)
cmaj_add_boost_library(predef              9aca7f5b609a731106a6d70e8dca9a4196dca968)
cmaj_add_boost_library(preprocessor        c4ea7e40d365ba28faecef8917d5c3f1e0121bf9)
cmaj_add_boost_library(regex               4cbcd3078e6ae10d05124379623a1bf03fcb9350)
cmaj_add_boost_library(smart_ptr           c4ae5e0c429f2792b45e51a19c2153bf975b38ae)
cmaj_add_boost_library(static_assert       ba72d3340f3dc6e773868107f35902292f84b07e)
cmaj_add_boost_library(static_string       ac84c4f40ec38f7a7237255738e3e5259aa4a1a8)
cmaj_add_boost_library(system              8f319f30c6988b9a54b761e6ddb97aed23f7996c)
cmaj_add_boost_library(throw_exception     7c8ec2114bc1f9ab2a8afbd629b96fbdd5901294)
cmaj_add_boost_library(type_traits         cc6fc3daa8e20c4a70b563d67ceb4c34d8c1c4d7)
cmaj_add_boost_library(utility             e0ecf927643b13c63dfd9a38741315ea8b845135)
cmaj_add_boost_library(winapi              39396bd78254053f3137510478e8f956bd2b83d4)
